import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { DEFAULT_CONFIG, defaultConfig, validateConfig, type SimConfig } from "../src/config.js";
import { SimError } from "../src/core/errors.js";
import {
  archiveProblem,
  consolidateProblems,
  find,
  HIGH_ATTEMPT_WARNING_THRESHOLD,
  logAttempt,
  REQUIRED_TEXT_FIELDS,
} from "../src/ledger/ops.js";
import { enqueueAttempt, loadQueue, newQueue, saveQueue } from "../src/queue.js";
import {
  BRIEFING_TITLE,
  CLI_FALLBACK_LINE,
  DEFAULT_QUEUE_RULE,
  DEFAULT_TOOL_RULE,
  defaultToolRule,
  EXPANDED_HEADING,
  INDEX_HEADING,
  PULL_RULE,
  renderShow,
  renderStaticPointer,
  renderSummary,
  SUMMARY_TITLE,
  verdictCounts,
} from "../src/ledger/render.js";
import { canonicalId, getProblem, loadLedger, newLedger, normalizeLedger, saveLedger } from "../src/ledger/store.js";
import { type Ledger, type LogAttemptInput, type LogResult, type Verdict } from "../src/ledger/types.js";
import { makeTempDir, rmDir, ts } from "./helpers.js";

function makeCfg(): SimConfig {
  const c = defaultConfig();
  c.tools_dir = "";
  return c;
}

function log(
  ledger: Ledger,
  verdict: Verdict | string = "falsified",
  n = 0,
  opts: Partial<LogAttemptInput> = {},
): LogResult {
  const pid = opts.pid;
  const name = pid === undefined && opts.name === undefined ? "Default problem" : opts.name;
  return logAttempt(ledger, {
    verdict,
    pid,
    name,
    what: opts.what ?? `tried approach ${n}`,
    predicted: opts.predicted,
    observed: opts.observed ?? `observed ${n}`,
    now: opts.now ?? ts(n),
    reverted: opts.reverted,
    files: opts.files,
    evidence: opts.evidence,
    timestamp: opts.timestamp,
  });
}

function idsIn(out: string): string[] {
  return Array.from(out.matchAll(/^- \*\*(P\d+)\*\*/gm), (m) => m[1]);
}

function bigLedger(nFalsified = 35, nFixed = 5, attempts = 3): Ledger {
  const ledger = newLedger();
  let k = 0;
  for (let i = 0; i < nFalsified; i++) {
    for (let j = 0; j < attempts; j++) {
      log(ledger, "falsified", k, {
        name: `Problem number ${i}`,
        what: `Approach ${i}.${j} ` + "detail ".repeat(25),
        observed: `Observed ${i}.${j} ` + "output ".repeat(15),
      });
      k += 1;
    }
  }
  for (let i = 0; i < nFixed; i++) {
    log(ledger, "fixed", k, { name: `Fixed problem number ${i}` });
    k += 1;
  }
  return ledger;
}

// --------------------------------------------------------------------------- creation, verdicts & archive protection

test("newLedger is empty and default config uses 16000 budget and AGENTS.md", () => {
  const ledger = newLedger();
  assert.deepEqual(ledger, { version: 1, next_id: 1, problems: [] });
  assert.equal(DEFAULT_CONFIG.summary_budget_chars, 16000);
  assert.deepEqual(DEFAULT_CONFIG.sync_targets, ["AGENTS.md"]);
});

test("logAttempt creates problem with required fields, optional predicted, and ergonomic reverted defaults", () => {
  const ledger = newLedger();
  // falsified defaults reverted: true even when reverted is omitted; predicted is optional
  const res = log(ledger, "falsified", 0, {
    name: "Reflection pass dark",
    files: ["a.cpp"],
    evidence: ["cap.png"],
  });
  assert.equal(res.created, true);
  const p = res.problem;
  assert.equal(p.id, "P1");
  assert.equal(ledger.next_id, 2);
  assert.equal(p.archived, false);
  const a1 = p.attempts[0];
  assert.equal(a1.attempt, 1);
  assert.equal(a1.verdict, "falsified");
  assert.equal(a1.reverted, true);
  assert.equal("predicted" in a1, false);
  assert.deepEqual(a1.files, ["a.cpp"]);
  assert.deepEqual(a1.evidence, ["cap.png"]);
  assert.equal(a1.timestamp, ts(0));
  assert.equal(p.updated_at, ts(0));

  // falsified with explicit reverted: false keeps diagnostic change
  const a2 = log(ledger, "falsified", 1, {
    pid: "P1",
    predicted: "Draw count differs",
    reverted: false,
  }).attempt;
  assert.equal(a2.reverted, false);
  assert.equal(a2.predicted, "Draw count differs");

  // partial / fixed / regressed default reverted: false, with opt-in reverted: true
  assert.equal(log(ledger, "partial", 2, { pid: "P1" }).attempt.reverted, false);
  assert.equal(log(ledger, "fixed", 3, { pid: "P1" }).attempt.reverted, false);
  assert.equal(log(ledger, "regressed", 4, { pid: "P1" }).attempt.reverted, false);
  assert.equal(log(ledger, "regressed", 5, { pid: "P1", reverted: true }).attempt.reverted, true);
});

test("verdicts accumulate without mutating archived flag; predicted shown in renderShow when present", () => {
  const ledger = newLedger();
  log(ledger, "falsified", 0, { name: "Cache race", what: "Tried atomic flag" });
  log(ledger, "falsified", 1, { pid: "P1", predicted: "No race", reverted: false });
  log(ledger, "fixed", 2, { pid: "P1" });
  const p = ledger.problems[0];
  assert.equal(p.archived, false);
  assert.equal(verdictCounts(p), "2 falsified, 1 fixed");

  const summary = renderSummary(ledger, makeCfg());
  assert.match(summary, /- \*\*P1\*\* \[2 falsified, 1 fixed\]: Cache race/);
  assert.ok(summary.includes("A1 ✗ falsified (reverted): Tried atomic flag | observed: observed 0"));
  assert.ok(summary.includes("A2 ✗ falsified: tried approach 1 | observed: observed 1"));

  const shown = renderShow(ledger, p);
  assert.ok(shown.includes("what: Tried atomic flag"));
  assert.ok(shown.includes("predicted: No race"));
  // A1 had no predicted, so only 1 predicted line should appear
  assert.equal(shown.split("predicted:").length - 1, 1);
});

test("logging against an archived or superseded problem fails with clear hint until unarchived", () => {
  const ledger = newLedger();
  log(ledger, "fixed", 0, { name: "Old shader bug" });
  log(ledger, "falsified", 1, { name: "Shader dup" });
  const consolidated = consolidateProblems(ledger, {
    sources: ["P1", "P2"],
    name: "Unified shader bug",
    now: ts(2),
  });
  assert.equal(consolidated.id, "P3");
  assert.equal(ledger.problems[0].archived, true);
  assert.equal(ledger.problems[0].superseded_by, "P3");

  // Logging by --id against superseded archived P1 fails with pointer to P3
  assert.throws(
    () => log(ledger, "regressed", 5, { pid: "P1" }),
    (err: unknown) =>
      err instanceof SimError &&
      err.message.includes("P1 is archived (superseded by P3)") &&
      err.message.includes("unarchive"),
  );
  // Logging by old name matches active P3 via aka (instead of hitting archived P1)
  const viaOldName = log(ledger, "partial", 6, { name: "  OLD shader BUG!! " });
  assert.equal(viaOldName.problem.id, "P3");
  assert.equal(viaOldName.created, false);

  // Archiving P3 directly and trying to log by id or name fails until unarchived
  const { changed } = archiveProblem(ledger, "P3", ts(7));
  assert.equal(changed, true);
  assert.equal(archiveProblem(ledger, "P3", ts(8)).changed, false);
  assert.throws(
    () => log(ledger, "regressed", 9, { pid: "P3" }),
    (err: unknown) => err instanceof SimError && err.message.includes("P3 is archived") && err.message.includes("unarchive"),
  );
  assert.throws(
    () => log(ledger, "regressed", 10, { name: "unified SHADER bug" }),
    (err: unknown) => err instanceof SimError && err.message.includes("P3 is archived") && err.message.includes("unarchive"),
  );
});

test("logAttempt rejects unevaluated attempts, bad verdict, bad targets, and warns on long fields", () => {
  const ledger = newLedger();
  for (const field of REQUIRED_TEXT_FIELDS) {
    assert.throws(() => log(ledger, "falsified", 0, { [field]: "   " }), SimError);
  }
  assert.equal(ledger.problems.length, 0);
  assert.equal(ledger.next_id, 1);

  assert.throws(() => log(ledger, "maybe"), /verdict/);
  assert.throws(() => log(ledger, "falsified", 0, { name: "x", pid: "P1" }), /either/);
  assert.throws(() => log(ledger, "falsified", 0, { name: "!!!" }), SimError);
  assert.throws(() => log(ledger, "falsified", 0, { pid: "P9" }), /unknown problem P9/);

  const res = log(ledger, "partial", 0, {
    what: "w".repeat(281),
    predicted: "p".repeat(281),
    observed: "x".repeat(281),
  });
  assert.ok(res.warnings.some((w) => w.includes("'what' is 281 chars")));
  assert.ok(res.warnings.some((w) => w.includes("'predicted' is 281 chars")));
  assert.ok(res.warnings.some((w) => w.includes("'observed' is 281 chars")));

  const res2 = log(ledger, "partial", 1, { observed: "y".repeat(280) });
  assert.deepEqual(res2.warnings, []);

  // Optional backdated timestamp validates ISO strings and preserves latest updated_at
  assert.throws(() => log(ledger, "falsified", 2, { timestamp: "not-a-date" }), /ISO timestamp/);
  const backdated = log(ledger, "falsified", 3, {
    pid: res2.problem.id,
    timestamp: "2025-01-15T10:00:00Z",
  });
  assert.equal(backdated.attempt.timestamp, "2025-01-15T10:00:00Z");
  assert.equal(backdated.problem.updated_at, ts(1));
});

// --------------------------------------------------------------------------- dedup, ids, non-destructive consolidate

test("normalized name dedup, canonicalId, and non-destructive consolidate preserves archived sources", () => {
  for (const raw of ["P3", "p3", "3", " P3 "]) {
    assert.equal(canonicalId(raw), "P3");
  }
  for (const bad of ["Q3", "P0", "0", "-1", ""]) {
    assert.throws(() => canonicalId(bad), SimError);
  }

  const ledger = newLedger();
  const a = log(ledger, "falsified", 0, { name: "Reflection pass output inverted" });
  const b = log(ledger, "partial", 1, { name: "  reflection PASS -- output, inverted!! " });
  const c = log(ledger, "falsified", 2, { name: "Shadow seams" });
  assert.equal(b.created, false);
  assert.equal(b.problem.id, a.problem.id);
  assert.equal(c.created, true);
  assert.equal(c.problem.id, "P2");

  const consolidated = consolidateProblems(ledger, {
    sources: ["P1", "P2"],
    name: "Render target coordinate & shadow alignment",
    now: ts(4),
  });
  assert.equal(consolidated.id, "P3");
  assert.equal(consolidated.archived, false);
  assert.deepEqual(consolidated.supersedes, ["P1", "P2"]);
  assert.deepEqual(consolidated.aka, ["Reflection pass output inverted", "Shadow seams"]);
  assert.deepEqual(
    consolidated.attempts.map((x) => x.timestamp),
    [ts(0), ts(1), ts(2)],
  );
  assert.deepEqual(
    consolidated.attempts.map((x) => x.origin),
    ["P1#1", "P1#2", "P2#1"],
  );

  // Originals remain intact on disk, archived with superseded_by pointing to P3
  const origP1 = getProblem(ledger, "P1");
  const origP2 = getProblem(ledger, "P2");
  assert.equal(origP1.archived, true);
  assert.equal(origP1.superseded_by, "P3");
  assert.equal(origP1.attempts.length, 2);
  assert.equal(origP2.archived, true);
  assert.equal(origP2.superseded_by, "P3");
  assert.equal(origP2.attempts.length, 1);

  // Logging by old source title routes to active P3; new title allocates P4
  const again = log(ledger, "partial", 5, { name: "shadow SEAMS" });
  assert.equal(again.problem.id, "P3");
  assert.equal(again.created, false);
  assert.equal(log(ledger, "partial", 6, { name: "Brand new" }).problem.id, "P4");

  // Re-consolidating an already-superseded problem fails with clear hint; single-source re-scoping works
  assert.throws(
    () => consolidateProblems(ledger, { sources: ["P1"], name: "Duplicate try" }),
    /already superseded by P3/,
  );
  assert.throws(
    () => consolidateProblems(ledger, { sources: ["P4", "P4"], name: "Dup source" }),
    /duplicate source problem P4/,
  );
  assert.throws(
    () => consolidateProblems(ledger, { sources: ["P4"], name: "Render target coordinate & shadow alignment" }),
    /matches existing active problem P3/,
  );

  const rescoped = consolidateProblems(ledger, {
    sources: ["P3"],
    name: "Generalized render target constraint",
    now: ts(7),
  });
  assert.equal(rescoped.id, "P5");
  assert.deepEqual(rescoped.supersedes, ["P3"]);
  // Original P1#1 origin is preserved across chained consolidations
  assert.equal(rescoped.attempts[0].origin, "P1#1");
  assert.equal(getProblem(ledger, "P3").superseded_by, "P5");
});

// --------------------------------------------------------------------------- deterministic summary & binary overflow

test("summary sorts deterministically by updated_at desc then id desc", () => {
  const cfg = makeCfg();
  const ledger = newLedger();
  log(ledger, "falsified", 1, { name: "Older falsified bug" });
  log(ledger, "fixed", 10, { name: "Recent fixed bug" });
  log(ledger, "partial", 5, { name: "Middle partial bug" });
  // Same timestamp as P3 -> higher ID (P4) comes before P3
  log(ledger, "falsified", 5, { name: "Tied timestamp bug" });

  // Default order: updated_at descending, then idNum descending -> P2 (t=10), P4 (t=5), P3 (t=5), P1 (t=1)
  const out = renderSummary(ledger, cfg);
  assert.deepEqual(idsIn(out), ["P2", "P4", "P3", "P1"]);
  assert.ok(out.includes("**P2** [1 fixed]: Recent fixed bug"));
  assert.ok(out.includes(EXPANDED_HEADING));
  assert.equal(out.includes(INDEX_HEADING), false);
});

test("archive hides problem from summary and find unless --include-archived", () => {
  const cfg = makeCfg();
  const ledger = newLedger();
  log(ledger, "fixed", 0, { name: "Old fixed bug", what: "Fixed stale cache key" });
  log(ledger, "falsified", 1, { name: "Live bug", what: "Checked race in loader" });
  archiveProblem(ledger, "P1", ts(2));

  const out = renderSummary(ledger, cfg);
  assert.equal(out.includes("Old fixed bug"), false);
  assert.ok(out.includes("Live bug"));

  assert.deepEqual(find(ledger, "cache"), []);
  const hits = find(ledger, "cache", { includeArchived: true });
  assert.deepEqual(
    hits.map((h) => h.problem.id),
    ["P1"],
  );
});

test("summary is binary all-full or all-1-line-index at the exact budget boundary", () => {
  const cfg = makeCfg();
  const ledger = bigLedger(35, 5, 3);
  log(ledger, "partial", 200, { name: "Targeted shader issue" });

  const fullLen = renderSummary(ledger, cfg, { budget: 1e9 }).length;
  assert.ok(fullLen > cfg.summary_budget_chars, `expected fullLen (${fullLen}) > ${cfg.summary_budget_chars}`);

  // Over budget -> ALL 41 visible problems rendered as 1-line index entries (none expanded)
  const out = renderSummary(ledger, cfg);
  const ids = idsIn(out);
  assert.equal(ids.length, 41);
  assert.equal(new Set(ids).size, 41);
  assert.equal(ids[0], "P41");
  assert.ok(out.includes(INDEX_HEADING));
  assert.equal(out.includes(EXPANDED_HEADING + "\n"), false);
  assert.equal(out.includes("  - A1 "), false, "index mode must not expand any problem attempts");
  assert.match(out, /over the 16000-char budget/);
  assert.ok(out.includes("Inspect entries with `find` by ID"));
  assert.ok(out.includes("[3 falsified]: Problem number 0 -> `sim find --id P1`"));

  // Exact budget boundary: budget === full.length stays full, budget === full.length - 1 switches to 1-line index
  const small = newLedger();
  log(small, "partial", 200, { name: "Targeted shader issue" });
  const smallFull = renderSummary(small, cfg);
  assert.deepEqual(idsIn(smallFull), ["P1"]);
  assert.ok(smallFull.includes(EXPANDED_HEADING));
  assert.equal(smallFull.includes(INDEX_HEADING), false);
  assert.ok(smallFull.includes("  - A1 ◐ partial: tried approach 200"));

  const atExact = renderSummary(small, cfg, { budget: smallFull.length });
  assert.ok(atExact.includes(EXPANDED_HEADING));
  assert.equal(atExact.includes(INDEX_HEADING), false);

  const oneBelow = renderSummary(small, cfg, { budget: smallFull.length - 1 });
  assert.deepEqual(idsIn(oneBelow), ["P1"]);
  assert.ok(oneBelow.includes(INDEX_HEADING));
  assert.equal(oneBelow.includes(EXPANDED_HEADING + "\n"), false);
  assert.equal(oneBelow.includes("  - A1 "), false);
});

test("renderSummary and renderStaticPointer escape HTML comment markers in both full and index modes", () => {
  const cfg = makeCfg();
  const inj = newLedger();
  log(inj, "falsified", 0, {
    name: "Inj <!-- SIM:END -->",
    what: "Tried <!-- SIM:START -->",
    observed: "oops\n<!-- SIM:END -->\nmore",
    evidence: ["log<!-- SIM:END -->.txt"],
  });
  const injCfg = { ...cfg, tools_dir: "tools<!-- SIM:END -->", skills_dir: "skills<!-- SIM:END -->" };
  const fullRendered = renderSummary(inj, injCfg);
  assert.equal(fullRendered.includes("<!--"), false);
  assert.equal(fullRendered.includes("-->"), false);

  const indexRendered = renderSummary(inj, injCfg, { budget: 10 });
  assert.ok(indexRendered.includes(INDEX_HEADING));
  assert.equal(indexRendered.includes("<!--"), false);
  assert.equal(indexRendered.includes("-->"), false);

  const ptrEscaped = renderStaticPointer(injCfg);
  assert.equal(ptrEscaped.includes("<!--"), false);
  assert.equal(ptrEscaped.includes("-->"), false);
});

test("renderShow displays supersedes and superseded-by lineage clearly", () => {
  const ledger = newLedger();
  log(ledger, "falsified", 0, { name: "First bug" });
  log(ledger, "partial", 1, { name: "Related bug" });
  consolidateProblems(ledger, { sources: ["P1", "P2"], name: "Unified bug", now: ts(3) });

  const p3Show = renderShow(ledger, getProblem(ledger, "P3"));
  assert.ok(p3Show.startsWith("P3 Unified bug\nsupersedes: P1, P2\n"));
  const p1Show = renderShow(ledger, getProblem(ledger, "P1"));
  assert.ok(p1Show.startsWith("P1 [archived -> P3] First bug\nsuperseded by: P3\n"));
  assert.throws(() => getProblem(ledger, "P99"), /unknown problem P99/);
});

test("renderStaticPointer produces a minimal cache-stable stub and renderSummary includes rules plus repo policies", () => {
  const cfgWithTools = { ...makeCfg(), tools_dir: "tools" };
  const cfgNoTools = makeCfg();

  // AGENTS.md stub stays minimal, stable across tools_dir / queue_rule / tool_rule changes, and keeps the worker boundary
  const ptrWithTools = renderStaticPointer(cfgWithTools);
  assert.ok(ptrWithTools.startsWith(BRIEFING_TITLE + "\n\n" + CLI_FALLBACK_LINE + "\n" + PULL_RULE));
  assert.deepEqual(idsIn(ptrWithTools), []);
  assert.equal(ptrWithTools.includes(EXPANDED_HEADING), false);
  assert.equal(ptrWithTools.includes(INDEX_HEADING), false);
  assert.ok(ptrWithTools.includes("extra_cwds"));
  assert.ok(ptrWithTools.includes(".sim/skill-drafts/<name>.md"));
  assert.ok(ptrWithTools.includes("`.agents/skills/`"));
  assert.ok(ptrWithTools.includes("`record`"));
  assert.ok(ptrWithTools.includes("`promote: true`"));
  assert.ok(ptrWithTools.includes("`check_tools`"));
  assert.ok(ptrWithTools.includes("`archive`") && ptrWithTools.includes("`consolidate`"));
  assert.equal(ptrWithTools.includes("`queue`"), false);
  assert.equal(ptrWithTools.includes("`log`"), false);

  // Changing tools_dir, queue_rule, or tool_rule leaves renderStaticPointer byte-identical (cache-stable)
  const ptrNoTools = renderStaticPointer(cfgNoTools);
  assert.equal(ptrNoTools, ptrWithTools);
  const ptrWithCustomRules = renderStaticPointer({
    ...cfgWithTools,
    queue_rule: "2. Record failed builds\nand root causes via `record` <!-- SIM:END -->.",
    tool_rule: "3. Prefer in-process `/rtx` commands\nand update skills <!-- SIM:END -->.",
  });
  assert.equal(ptrWithCustomRules, ptrWithTools);

  // Marker comments in skills_dir are escaped in renderStaticPointer
  const escapedPtr = renderStaticPointer({ ...cfgWithTools, skills_dir: "skills<!-- SIM:END -->" });
  assert.equal(escapedPtr.includes("<!--"), false);
  assert.equal(escapedPtr.includes("-->"), false);

  // validateConfig omits empty/default tool_rule, preserves non-empty trimmed tool_rule, and rejects non-strings
  assert.equal("tool_rule" in validateConfig({}), false);
  assert.equal("tool_rule" in validateConfig({ tool_rule: "   " }), false);
  assert.equal(validateConfig({ tool_rule: "  Use /rtx commands.  " }).tool_rule, "Use /rtx commands.");
  assert.throws(() => validateConfig({ tool_rule: 42 }), /config\.tool_rule must be a string/);

  // Pulled briefing carries SUMMARY_RULES plus repo Recording/Tooling policies (default and custom)
  const small = newLedger();
  log(small, "falsified", 0, { name: "Small" });
  const pulledWithTools = renderSummary(small, cfgWithTools);
  assert.ok(pulledWithTools.startsWith(SUMMARY_TITLE + "\n\nHow to use these entries:\n"));
  assert.equal(pulledWithTools.includes(CLI_FALLBACK_LINE), false);
  assert.equal(pulledWithTools.includes(PULL_RULE), false);
  assert.ok(pulledWithTools.includes("1. Treat entries as prior experience, not rigid rules."));
  assert.ok(pulledWithTools.includes("Keep one specific root cause per `P#`"));
  assert.ok(pulledWithTools.includes("Never dump unrelated fixes or wave/milestone changelogs"));
  assert.ok(pulledWithTools.includes('separate `verdict: "falsified"` attempts rather than burying them'));
  assert.ok(pulledWithTools.includes("verify prior claims after major refactors or environment changes"));
  assert.ok(pulledWithTools.includes(`- Recording policy: ${DEFAULT_QUEUE_RULE}`));
  assert.ok(pulledWithTools.includes(`- Tooling policy: ${defaultToolRule("tools")}`));
  assert.ok(pulledWithTools.includes("in-process commands, live client APIs, helper mods, or scripts"));
  assert.ok(pulledWithTools.includes("`record`") && pulledWithTools.includes("`consolidate`") && pulledWithTools.includes("`promote: true`"));
  assert.equal(pulledWithTools.includes("`queue`"), false);
  assert.equal(pulledWithTools.includes("Weight entries more heavily"), false);
  assert.equal(pulledWithTools.includes("promote_skills"), false);

  const pulledNoTools = renderSummary(small, cfgNoTools);
  assert.equal(pulledNoTools.includes("`tools/`"), false);
  assert.ok(pulledNoTools.includes(`- Tooling policy: ${DEFAULT_TOOL_RULE}`));

  // Custom queue_rule and tool_rule render in summary, strip leading numbers, flatten newlines, and escape HTML comments
  const pulledCustom = renderSummary(small, {
    ...cfgWithTools,
    queue_rule: "2. Record failed builds\nand root causes via `record` <!-- SIM:END -->.",
    tool_rule: "3. Prefer in-process `/rtx` commands\nand update skills <!-- SIM:END -->.",
  });
  assert.ok(pulledCustom.includes("- Recording policy: Record failed builds and root causes via `record` &lt;!-- SIM:END --&gt;."));
  assert.ok(pulledCustom.includes("- Tooling policy: Prefer in-process `/rtx` commands and update skills &lt;!-- SIM:END --&gt;."));
  assert.equal(pulledCustom.includes("non-obvious root causes"), false);
  assert.equal(pulledCustom.includes("live client APIs"), false);
  assert.equal(pulledCustom.includes("<!--"), false);
  assert.equal(pulledCustom.includes("-->"), false);

  const pulledCustomNoTools = renderSummary(small, {
    ...cfgNoTools,
    tool_rule: "Use the in-process console bridge and keep skills updated.",
  });
  assert.ok(pulledCustomNoTools.includes("- Tooling policy: Use the in-process console bridge and keep skills updated."));
});

// --------------------------------------------------------------------------- persistence & normalization

test("save/load roundtrip omits empty/default fields and normalizeLedger strips legacy keys", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));

  const ledger = newLedger();
  log(ledger, "partial", 0, { name: "Persist me", predicted: "Should persist predicted" });
  saveLedger(dir, ledger);
  const rawSaved = JSON.parse(fs.readFileSync(path.join(dir, ".sim", "ledger.json"), "utf8")) as {
    project?: unknown;
    problems: Array<Record<string, unknown> & { attempts: Array<Record<string, unknown>> }>;
  };
  assert.equal("project" in rawSaved, false);
  assert.equal("archived" in rawSaved.problems[0], false);
  assert.equal("tags" in rawSaved.problems[0], false);
  assert.equal("opened_at" in rawSaved.problems[0], false);
  assert.equal("reverted" in rawSaved.problems[0].attempts[0], false);
  assert.equal("files" in rawSaved.problems[0].attempts[0], false);
  assert.equal("evidence" in rawSaved.problems[0].attempts[0], false);
  assert.equal("harness" in rawSaved.problems[0].attempts[0], false);
  assert.equal("model" in rawSaved.problems[0].attempts[0], false);
  assert.equal(rawSaved.problems[0].attempts[0].predicted, "Should persist predicted");
  assert.deepEqual(loadLedger(dir), ledger);

  // Unknown extra keys on problems/attempts/top-level are stripped cleanly and next_id advances past max problem ID
  const norm = normalizeLedger({
    version: 1,
    project: "x",
    next_id: 1,
    aliases: { P7: "P2" },
    problems: [
      {
        id: "P2",
        name: "Persisted entry",
        archived: false,
        tags: ["legacy-tag", "wave9"],
        supersedes: ["p1"],
        extra_field: true,
        attempts: [
          {
            attempt: 1,
            what: "Tried lock rewrite",
            predicted: "Deadlock disappears",
            observed: "Still deadlocks",
            verdict: "falsified",
            reverted: true,
            extra_attempt_field: 123,
            files: [],
            evidence: [],
            harness: "",
            model: "",
            timestamp: ts(0),
          },
        ],
      },
    ],
  });
  assert.equal(norm.next_id, 3);
  assert.equal("aliases" in norm, false);
  assert.deepEqual(norm.problems[0].supersedes, ["P1"]);
  assert.equal("extra_field" in norm.problems[0], false);
  assert.equal("tags" in norm.problems[0], false);
  assert.equal("extra_attempt_field" in norm.problems[0].attempts[0], false);
  assert.equal(norm.problems[0].attempts[0].what, "Tried lock rewrite");
  assert.equal(norm.problems[0].attempts[0].predicted, "Deadlock disappears");

  // Legacy on-disk .sim/ledger.json with tags loads cleanly and omits tags when re-saved
  fs.writeFileSync(
    path.join(dir, ".sim", "ledger.json"),
    JSON.stringify({
      version: 1,
      next_id: 2,
      problems: [
        {
          id: "P1",
          name: "Legacy tagged problem",
          tags: ["wave9", "vulkan", "legacy"],
          updated_at: ts(0),
          attempts: [
            {
              attempt: 1,
              what: "Fixed legacy shader",
              observed: "Passed",
              verdict: "fixed",
              timestamp: ts(0),
            },
          ],
        },
      ],
    }),
    "utf8",
  );
  const loadedLegacy = loadLedger(dir);
  assert.equal(loadedLegacy.problems.length, 1);
  assert.equal("tags" in loadedLegacy.problems[0], false);
  saveLedger(dir, loadedLegacy);
  assert.equal(fs.readFileSync(path.join(dir, ".sim", "ledger.json"), "utf8").includes("\"tags\""), false);

  // Legacy on-disk .sim/queue.json with tags also loads cleanly and strips tags on save
  fs.writeFileSync(
    path.join(dir, ".sim", "queue.json"),
    JSON.stringify({
      version: 1,
      next_id: 2,
      items: [
        {
          id: "Q1",
          name: "Legacy queued item",
          what: "Tried old tagged approach",
          tags: ["legacy-q", "wave9"],
          timestamp: ts(0),
        },
      ],
    }),
    "utf8",
  );
  const loadedLegacyQueue = loadQueue(dir);
  assert.equal(loadedLegacyQueue.items.length, 1);
  assert.equal("tags" in loadedLegacyQueue.items[0], false);
  saveQueue(dir, loadedLegacyQueue);
  assert.equal(fs.readFileSync(path.join(dir, ".sim", "queue.json"), "utf8").includes("\"tags\""), false);

  assert.throws(() => normalizeLedger({ problems: [{ id: "P1" }, { id: "p1" }] }), SimError);
  assert.throws(() => normalizeLedger({ problems: [{ id: "P1", archived: "yes" }] }), /boolean/);
  for (const badVer of [99, 0, true]) {
    assert.throws(() => normalizeLedger({ version: badVer }), SimError);
    assert.throws(() => validateConfig({ version: badVer }), SimError);
  }

  fs.writeFileSync(path.join(dir, ".sim", "ledger.json"), "{not json", "utf8");
  assert.throws(() => loadLedger(dir), /not valid JSON/);

  // Unsafe integers above MAX_SAFE_INTEGER rejected by canonicalId
  assert.throws(() => canonicalId("P99999999999999999999999"), SimError);
  assert.throws(() => canonicalId("P9007199254740993"), SimError);

  // Invalid commits fail BEFORE mutating ledger.next_id / ledger.problems
  const cleanLedger = newLedger();
  assert.throws(
    () =>
      logAttempt(cleanLedger, {
        name: "Should not persist",
        what: "Tried bad sha",
        observed: "Failed",
        verdict: "fixed",
        commits: ["not-a-sha"],
      }),
    SimError,
  );
  assert.equal(cleanLedger.next_id, 1);
  assert.equal(cleanLedger.problems.length, 0);

  // ISO-8601 chronology respects sub-second timestamps and timezone offsets in logAttempt & consolidateProblems
  const chrono = newLedger();
  logAttempt(chrono, {
    name: "Chrono A",
    what: "At 12:00:00Z",
    observed: "First",
    verdict: "falsified",
    timestamp: "2026-01-01T12:00:00Z",
  });
  logAttempt(chrono, {
    pid: "P1",
    what: "At 12:00:00.500Z (500ms later)",
    observed: "Second",
    verdict: "partial",
    timestamp: "2026-01-01T12:00:00.500Z",
  });
  assert.equal(chrono.problems[0].updated_at, "2026-01-01T12:00:00.500Z");

  logAttempt(chrono, {
    name: "Chrono B",
    what: "At 13:00:00+02:00 (= 11:00:00Z, earliest)",
    observed: "Earliest",
    verdict: "fixed",
    timestamp: "2026-01-01T13:00:00+02:00",
  });
  const merged = consolidateProblems(chrono, { sources: ["P1", "P2"], name: "Chrono merged" });
  assert.deepEqual(
    merged.attempts.map((a) => a.timestamp),
    ["2026-01-01T13:00:00+02:00", "2026-01-01T12:00:00Z", "2026-01-01T12:00:00.500Z"],
  );
});

test("non-blocking soft hygiene warnings fire on high-attempt P#, wave prefixes, and buried falsified tries while staying silent on clean inputs", () => {
  const ledger = newLedger();

  // 1. High-attempt-count split warning: silent for existing attempts 0..7 (attempts #1..#8), fires at >= 8 existing
  for (let i = 0; i < HIGH_ATTEMPT_WARNING_THRESHOLD; i++) {
    const res = log(ledger, "partial", i, {
      ...(i === 0 ? { name: "Shader uniform buffer alignment mismatch" } : { pid: "P1" }),
      what: `Adjusted uniform stride offset candidate ${i}`,
      observed: `Alignment check step ${i} still differs`,
    });
    assert.deepEqual(res.warnings, [], `attempt ${i + 1} (existing=${i}) should emit zero warnings`);
  }
  const ninthByPid = log(ledger, "fixed", 8, {
    pid: "P1",
    what: "Aligned std140 struct padding to 16 bytes",
    observed: "Uniform layout matches SPIR-V reflection",
  });
  assert.equal(ninthByPid.attempt.attempt, 9);
  assert.equal(ninthByPid.warnings.length, 1);
  assert.match(ninthByPid.warnings[0], /P1 already has 8 attempts.*exact same root cause.*new P# via 'name'/);

  // Matching existing high-attempt problem by name also emits the split warning
  const tenthByName = log(ledger, "partial", 9, {
    name: "shader uniform buffer alignment mismatch",
    what: "Checked secondary pipeline layout",
    observed: "Second pipeline still unaligned",
  });
  assert.equal(tenthByName.created, false);
  assert.equal(tenthByName.warnings.length, 1);
  assert.match(tenthByName.warnings[0], /P1 already has 9 attempts/);

  // 2. Wave/milestone/sprint/phase changelog prefix warning
  for (const prefixTitle of [
    "Wave 4: renderer and lock cleanup",
    "sprint 12 - auth fixes",
    "Milestone 2 — storage overhaul",
    "Phase 3–perf improvements",
  ]) {
    const waveNameRes = log(ledger, "fixed", 10, {
      name: prefixTitle,
      what: "Fixed texture sampling offset",
      observed: "Sample test passed",
    });
    assert.equal(waveNameRes.warnings.length, 1, `expected wave warning for ${prefixTitle}`);
    assert.match(waveNameRes.warnings[0], /'name' starts with a wave\/milestone changelog prefix/);
  }

  const waveWhatRes = log(ledger, "fixed", 11, {
    name: "Cache eviction leak",
    what: "Wave 2: fixed cache eviction and unrelated CLI parsing",
    observed: "Tests pass",
  });
  assert.equal(waveWhatRes.warnings.length, 1);
  assert.match(waveWhatRes.warnings[0], /'what' starts with a wave\/milestone changelog prefix/);

  const waveBothRes = log(ledger, "fixed", 12, {
    name: "Sprint 5: mixed fixes",
    what: "Phase 1: updated lock and schema",
    observed: "All green",
  });
  assert.equal(waveBothRes.warnings.length, 1);
  assert.match(waveBothRes.warnings[0], /'name' and 'what' starts with a wave\/milestone changelog prefix/);

  // Non-prefix mentions of wave/phase stay completely silent
  const cleanWaveMention = log(ledger, "fixed", 13, {
    name: "Wavefront OBJ parser drops normals",
    what: "Fixed shader phase 1 alignment in vertex loader",
    observed: "OBJ normals match reference",
  });
  assert.deepEqual(cleanWaveMention.warnings, []);

  // 3. Buried-falsified warning on fixed/partial verdicts, silent on falsified/regressed and clean entries
  for (const phrase of [
    "reverted",
    "falsified",
    "first tried",
    "initially tried",
    "did not fix",
    "didn't fix",
    "does not fix",
    "dead end",
  ]) {
    const inWhat = log(ledger, "fixed", 20, {
      name: `Buried what ${phrase}`,
      what: `Tried cache tweak (${phrase}), then fixed lock order`,
      observed: "Deadlock gone",
    });
    assert.equal(inWhat.warnings.length, 1, `expected buried-falsified warning for '${phrase}' in what`);
    assert.match(inWhat.warnings[0], /'fixed' attempt mentions a reverted or failed earlier try.*verdict='falsified'/);

    const inObs = log(ledger, "partial", 21, {
      name: `Buried obs ${phrase}`,
      what: "Raised worker queue limit",
      observed: `Lower limit ${phrase}; higher limit reduced timeouts`,
    });
    assert.equal(inObs.warnings.length, 1, `expected buried-falsified warning for '${phrase}' in observed`);
    assert.match(inObs.warnings[0], /'partial' attempt mentions a reverted or failed earlier try.*verdict='falsified'/);
  }

  for (const otherVerdict of ["falsified", "regressed"] as const) {
    const okRes = log(ledger, otherVerdict, 30, {
      name: `Allowed ${otherVerdict} phrasing`,
      what: "First tried clearing cache (reverted)",
      observed: "Did not fix the race; dead end confirmed",
    });
    assert.deepEqual(okRes.warnings, [], `${otherVerdict} should not emit buried-falsified warning`);
  }

  // 4. Coexists with existing >280-char soft length warnings without blocking
  const combined = log(ledger, "fixed", 31, {
    pid: "P1",
    what: "Wave 9: first tried clamping, then " + "x".repeat(260),
    observed: "Verified output",
  });
  assert.ok(combined.warnings.some((w) => w.includes("'what' is")));
  assert.ok(combined.warnings.some((w) => w.includes("P1 already has")));
  assert.ok(combined.warnings.some((w) => w.includes("wave/milestone changelog prefix")));
  assert.ok(combined.warnings.some((w) => w.includes("verdict='falsified'")));

  // 5. enqueueAttempt shares the exact same non-blocking hygiene warnings (and stays silent when awaiting feedback)
  const queue = newQueue();
  const qClean = enqueueAttempt(queue, {
    name: "Clean staged problem",
    what: "First tried probing lock state (reverted)",
  });
  assert.deepEqual(qClean.warnings, [], "awaiting-feedback stage without verdict should not fire buried-falsified");

  const qWarn = enqueueAttempt(queue, {
    pid: "P1",
    existingProblem: getProblem(ledger, "P1"),
    what: "Milestone 4: first tried bump, then patched",
    observed: "Didn't fix until second patch",
    verdict: "fixed",
  });
  assert.equal(qWarn.item.id, "Q2");
  assert.equal(qWarn.warnings.length, 3);
  assert.ok(qWarn.warnings.some((w) => w.includes("P1 already has")));
  assert.ok(qWarn.warnings.some((w) => w.includes("wave/milestone changelog prefix")));
  assert.ok(qWarn.warnings.some((w) => w.includes("verdict='falsified'")));
});
