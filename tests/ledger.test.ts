import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { DEFAULT_CONFIG, defaultConfig, SimError, validateConfig, type SimConfig } from "../src/config.js";
import * as led from "../src/ledger.js";
import { makeTempDir, rmDir, ts } from "./helpers.js";

function makeCfg(): SimConfig {
  const c = defaultConfig("demo");
  c.tools_dir = "";
  return c;
}

function log(
  ledger: led.Ledger,
  verdict: led.Verdict | string = "falsified",
  n = 0,
  opts: Partial<led.LogAttemptInput> = {},
): led.LogResult {
  const pid = opts.pid;
  const name = pid === undefined && opts.name === undefined ? "Default problem" : opts.name;
  return led.logAttempt(ledger, {
    verdict,
    pid,
    name,
    what: opts.what ?? `tried approach ${n}`,
    predicted: opts.predicted,
    observed: opts.observed ?? `observed ${n}`,
    now: opts.now ?? ts(n),
    reopen: opts.reopen,
    reverted: opts.reverted,
    files: opts.files,
    evidence: opts.evidence,
    tags: opts.tags,
    meta: opts.meta,
    harness: opts.harness,
    model: opts.model,
  });
}

function idsIn(out: string): string[] {
  return Array.from(out.matchAll(/^- \*\*(P\d+)\*\*/gm), (m) => m[1]);
}

function bigLedger(nFalsified = 35, nFixed = 5, attempts = 3): led.Ledger {
  const ledger = led.newLedger();
  let k = 0;
  for (let i = 0; i < nFalsified; i++) {
    for (let j = 0; j < attempts; j++) {
      log(ledger, "falsified", k, {
        name: `Problem number ${i}`,
        what: `Approach ${i}.${j} ` + "detail ".repeat(25),
        observed: `Observed ${i}.${j} ` + "output ".repeat(15),
        tags: [`area${i % 4}`],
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
  const ledger = led.newLedger("demo");
  assert.deepEqual(ledger, { version: 1, project: "demo", next_id: 1, aliases: {}, problems: [] });
  assert.equal(DEFAULT_CONFIG.summary_budget_chars, 16000);
  assert.deepEqual(DEFAULT_CONFIG.sync_targets, ["AGENTS.md"]);
});

test("logAttempt creates problem with required fields, optional predicted, and ergonomic reverted defaults", () => {
  const ledger = led.newLedger("demo");
  // falsified defaults reverted: true even when reverted is omitted; predicted is optional
  const res = log(ledger, "falsified", 0, {
    name: "Reflection pass dark",
    files: ["a.cpp"],
    evidence: ["cap.png"],
    tags: ["vulkan", "reflections"],
    meta: ["repro=run_ref --case 04"],
    harness: "dsh",
    model: "m1",
  });
  assert.equal(res.created, true);
  assert.equal(res.reopened, false);
  const p = res.problem;
  assert.equal(p.id, "P1");
  assert.equal(ledger.next_id, 2);
  assert.equal(p.archived, false);
  assert.deepEqual(p.tags, ["vulkan", "reflections"]);
  assert.deepEqual(p.meta, { repro: "run_ref --case 04" });
  const a1 = p.attempts[0];
  assert.equal(a1.attempt, 1);
  assert.equal(a1.verdict, "falsified");
  assert.equal(a1.reverted, true);
  assert.equal("predicted" in a1, false);
  assert.deepEqual(a1.files, ["a.cpp"]);
  assert.deepEqual(a1.evidence, ["cap.png"]);
  assert.equal(a1.harness, "dsh");
  assert.equal(a1.model, "m1");
  assert.equal(a1.timestamp, ts(0));
  assert.equal(p.opened_at, ts(0));
  assert.equal(p.updated_at, ts(0));

  // falsified with explicit reverted: false keeps diagnostic change
  const a2 = log(ledger, "falsified", 1, {
    pid: "P1",
    predicted: "Draw count differs",
    reverted: false,
    meta: { metric: "psnr" },
  }).attempt;
  assert.equal(a2.reverted, false);
  assert.equal(a2.predicted, "Draw count differs");
  assert.deepEqual(p.meta, { repro: "run_ref --case 04", metric: "psnr" });
  assert.ok(led.headerBracket(p).includes("repro=run_ref --case 04, metric=psnr"));
  const shown = led.renderShow(ledger, p);
  assert.ok(shown.includes("meta.repro: run_ref --case 04"));
  assert.ok(shown.includes("meta.metric: psnr"));
  assert.equal(led.find(ledger, "metric=psnr").length, 1);

  // partial / fixed / regressed default reverted: false, with opt-in reverted: true
  assert.equal(log(ledger, "partial", 2, { pid: "P1" }).attempt.reverted, false);
  assert.equal(log(ledger, "fixed", 3, { pid: "P1" }).attempt.reverted, false);
  assert.equal(log(ledger, "regressed", 4, { pid: "P1" }).attempt.reverted, false);
  assert.equal(log(ledger, "regressed", 5, { pid: "P1", reverted: true }).attempt.reverted, true);
});

test("verdicts accumulate without mutating archived flag; harness/model omitted from briefing and shown in show", () => {
  const ledger = led.newLedger();
  log(ledger, "falsified", 0, { name: "Cache race", what: "Tried atomic flag", harness: "dsh", model: "model-x" });
  log(ledger, "falsified", 1, { pid: "P1", predicted: "No race", reverted: false });
  log(ledger, "fixed", 2, { pid: "P1", harness: "codex", model: "model-y" });
  const p = ledger.problems[0];
  assert.equal(p.archived, false);
  assert.equal(led.verdictCounts(p), "2 falsified, 1 fixed");

  const summary = led.renderSummary(ledger, makeCfg());
  assert.match(summary, /- \*\*P1\*\* \[2 falsified, 1 fixed\]: Cache race/);
  assert.ok(summary.includes("A1 ✗ falsified (reverted): Tried atomic flag | observed: observed 0"));
  assert.ok(summary.includes("A2 ✗ falsified: tried approach 1 | observed: observed 1"));
  assert.equal(summary.includes("model-x"), false);
  assert.equal(summary.includes("harness="), false);

  const shown = led.renderShow(ledger, p);
  assert.match(shown, /harness=dsh model=model-x/);
  assert.match(shown, /harness=codex model=model-y/);
  assert.ok(shown.includes("what: Tried atomic flag"));
  assert.ok(shown.includes("predicted: No race"));
  // A1 had no predicted, so only 1 predicted line should appear
  assert.equal(shown.split("predicted:").length - 1, 1);
});

test("logging against an archived problem fails with clear hint unless --reopen is passed (by id, alias, and name)", () => {
  const ledger = led.newLedger();
  log(ledger, "fixed", 0, { name: "Old shader bug" });
  log(ledger, "falsified", 1, { name: "Shader dup" });
  led.merge(ledger, "P2", "P1", ts(2));
  const { changed } = led.archiveProblem(ledger, "P1", ts(3));
  assert.equal(changed, true);
  assert.equal(ledger.problems[0].archived, true);

  // Idempotent archive
  assert.equal(led.archiveProblem(ledger, "P1", ts(4)).changed, false);

  // Logging by --id fails
  assert.throws(
    () => log(ledger, "regressed", 5, { pid: "P1" }),
    (err: unknown) => err instanceof SimError && err.message.includes("P1 is archived") && err.message.includes("--reopen"),
  );
  // Logging by alias fails
  assert.throws(
    () => log(ledger, "regressed", 6, { pid: "P2" }),
    (err: unknown) => err instanceof SimError && err.message.includes("P1 is archived") && err.message.includes("--reopen"),
  );
  // Logging by normalized --name fails
  assert.throws(
    () => log(ledger, "regressed", 7, { name: "  OLD shader BUG!! " }),
    (err: unknown) => err instanceof SimError && err.message.includes("P1 is archived") && err.message.includes("--reopen"),
  );
  assert.equal(ledger.problems[0].attempts.length, 2);

  // Passing reopen: true unarchives and logs cleanly
  const res = log(ledger, "regressed", 8, { pid: "P2", reopen: true });
  assert.equal(res.reopened, true);
  assert.equal(res.resolvedFrom, "P2");
  assert.equal(res.problem.archived, false);
  assert.equal(res.problem.attempts.length, 3);
});

test("logAttempt rejects unevaluated attempts, bad verdict, bad targets, and warns on long fields", () => {
  const ledger = led.newLedger();
  for (const field of led.REQUIRED_TEXT_FIELDS) {
    assert.throws(() => log(ledger, "falsified", 0, { [field]: "   " }), SimError);
  }
  assert.equal(ledger.problems.length, 0);
  assert.equal(ledger.next_id, 1);

  assert.throws(() => log(ledger, "maybe"), /verdict/);
  assert.throws(() => log(ledger, "falsified", 0, { meta: ["badentry"] }), /key=value/);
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
});

// --------------------------------------------------------------------------- dedup, ids, aliases, merge

test("normalized name dedup, canonicalId, and chronological merge with aliases", () => {
  for (const raw of ["P3", "p3", "3", " P3 "]) {
    assert.equal(led.canonicalId(raw), "P3");
  }
  for (const bad of ["Q3", "P0", "0", "-1", ""]) {
    assert.throws(() => led.canonicalId(bad), SimError);
  }

  const ledger = led.newLedger();
  const a = log(ledger, "falsified", 0, { name: "Reflection pass output inverted", meta: { ref: "r1" } });
  const b = log(ledger, "partial", 1, { name: "  reflection PASS -- output, inverted!! " });
  const c = log(ledger, "falsified", 2, { name: "Shadow seams", tags: ["gpu"], meta: { ref: "s1", area: "shadows" } });
  assert.equal(b.created, false);
  assert.equal(b.problem.id, a.problem.id);
  assert.equal(c.created, true);
  assert.equal(c.problem.id, "P2");

  const merged = led.merge(ledger, "P2", "P1", ts(4));
  assert.equal(merged.id, "P1");
  assert.deepEqual(
    merged.attempts.map((x) => x.timestamp),
    [ts(0), ts(1), ts(2)],
  );
  assert.deepEqual(
    merged.attempts.map((x) => x.origin),
    [undefined, undefined, "P2#1"],
  );
  assert.deepEqual(merged.tags, ["gpu"]);
  assert.deepEqual(merged.meta, { ref: "r1", area: "shadows" });
  assert.deepEqual(ledger.aliases, { P2: "P1" });

  const again = log(ledger, "partial", 5, { name: "shadow SEAMS" });
  assert.equal(again.problem.id, "P1");
  assert.equal(again.created, false);
  assert.equal(log(ledger, "partial", 6, { name: "Brand new" }).problem.id, "P3");
});

test("merge stays unarchived if either problem is unarchived and chains aliases", () => {
  const ledger = led.newLedger();
  log(ledger, "fixed", 0, { name: "A" });
  log(ledger, "falsified", 1, { name: "B" });
  log(ledger, "falsified", 2, { name: "C" });
  led.archiveProblem(ledger, "P1", ts(3));
  led.merge(ledger, "P3", "P2", ts(4));
  const d = led.merge(ledger, "P2", "P1", ts(5));
  assert.equal(d.archived, false);
  assert.deepEqual(ledger.aliases, { P3: "P1", P2: "P1" });
  assert.deepEqual(led.aliasesOf(ledger, "P1"), ["P2", "P3"]);
  assert.throws(() => led.merge(ledger, "P3", "P1"), /already the same/);
});

// --------------------------------------------------------------------------- deterministic summary, tag filtering & binary overflow

test("summary sorts deterministically by updated_at desc then id desc, and tags act as a case-insensitive hard filter", () => {
  const cfg = makeCfg();
  const ledger = led.newLedger();
  log(ledger, "falsified", 1, { name: "Older falsified bug", tags: ["Net"] });
  log(ledger, "fixed", 10, { name: "Recent fixed bug", tags: ["render"] });
  log(ledger, "partial", 5, { name: "Middle partial bug", tags: ["net", "io"] });
  // Same timestamp as P3 -> higher ID (P4) comes before P3
  log(ledger, "falsified", 5, { name: "Tied timestamp bug", tags: ["gpu"] });

  // Default order: updated_at descending, then idNum descending -> P2 (t=10), P4 (t=5), P3 (t=5), P1 (t=1)
  const out = led.renderSummary(ledger, cfg);
  assert.deepEqual(idsIn(out), ["P2", "P4", "P3", "P1"]);
  assert.ok(out.includes("**P2** [render | 1 fixed]: Recent fixed bug"));
  assert.ok(out.includes(led.EXPANDED_HEADING));
  assert.equal(out.includes(led.INDEX_HEADING), false);

  // Tag hard filter (case-insensitive, matches ANY requested tag)
  const byNet = led.renderSummary(ledger, cfg, { tags: ["NET"] });
  assert.deepEqual(idsIn(byNet), ["P3", "P1"]);
  assert.equal(byNet.includes("Recent fixed bug"), false);
  assert.equal(byNet.includes("Tied timestamp bug"), false);

  const byMulti = led.renderSummary(ledger, cfg, { tags: ["render", "GPU"] });
  assert.deepEqual(idsIn(byMulti), ["P2", "P4"]);
  assert.equal(byMulti.includes("Older falsified bug"), false);

  // Non-matching tag returns informative empty state even with tiny budget, and escapes markers
  const noMatch = led.renderSummary(ledger, cfg, { tags: ["missing<!-- SIM:END -->"], budget: 10 });
  assert.deepEqual(idsIn(noMatch), []);
  assert.ok(noMatch.includes("no non-archived problems match tags:"));
  assert.equal(noMatch.includes("<!--"), false);
  assert.equal(noMatch.includes("-->"), false);
  assert.equal(noMatch.includes(led.INDEX_HEADING), false);
});

test("archive hides problem from summary (even with matching tags) and find unless --include-archived", () => {
  const cfg = makeCfg();
  const ledger = led.newLedger();
  log(ledger, "fixed", 0, { name: "Old fixed bug", what: "Fixed stale cache key", tags: ["cache"] });
  log(ledger, "falsified", 1, { name: "Live bug", what: "Checked race in loader", tags: ["io"] });
  led.archiveProblem(ledger, "P1", ts(2));

  const out = led.renderSummary(ledger, cfg);
  assert.equal(out.includes("Old fixed bug"), false);
  assert.ok(out.includes("Live bug"));

  const byTag = led.renderSummary(ledger, cfg, { tags: ["cache"] });
  assert.equal(byTag.includes("Old fixed bug"), false);
  assert.deepEqual(idsIn(byTag), []);

  assert.deepEqual(led.find(ledger, "cache"), []);
  const hits = led.find(ledger, "cache", { includeArchived: true });
  assert.deepEqual(
    hits.map((h) => h.problem.id),
    ["P1"],
  );
});

test("summary is binary all-full or all-1-line-index, and tag filtering can bring an over-budget ledger back to full mode", () => {
  const cfg = makeCfg();
  const ledger = bigLedger(35, 5, 3);
  // Add a distinct tag to one problem so we can filter back into full mode
  log(ledger, "partial", 200, { name: "Targeted shader issue", tags: ["rare-tag"] });

  const fullLen = led.renderSummary(ledger, cfg, { budget: 1e9 }).length;
  assert.ok(fullLen > cfg.summary_budget_chars, `expected fullLen (${fullLen}) > ${cfg.summary_budget_chars}`);

  // Over budget -> ALL 41 visible problems rendered as 1-line index entries (none expanded)
  const out = led.renderSummary(ledger, cfg);
  const ids = idsIn(out);
  assert.equal(ids.length, 41);
  assert.equal(new Set(ids).size, 41);
  assert.equal(ids[0], "P41");
  assert.ok(out.includes(led.INDEX_HEADING));
  assert.equal(out.includes(led.EXPANDED_HEADING), false);
  assert.equal(out.includes("  - A1 "), false, "index mode must not expand any problem attempts");
  assert.match(out, /exceeded budget \(16000 chars\)/);
  assert.ok(out.includes("sim show P1 P2"));
  assert.ok(out.includes("[area0 | 3 falsified]: Problem number 0 -> `sim show P1`"));

  // Filtering with a tag whose subset fits within budget switches back to full mode!
  const filteredFull = led.renderSummary(ledger, cfg, { tags: ["rare-tag"] });
  assert.deepEqual(idsIn(filteredFull), ["P41"]);
  assert.ok(filteredFull.includes(led.EXPANDED_HEADING));
  assert.equal(filteredFull.includes(led.INDEX_HEADING), false);
  assert.ok(filteredFull.includes("  - A1 ◐ partial: tried approach 200"));

  // Exact budget boundary: budget === full.length stays full, budget === full.length - 1 switches to 1-line index
  const atExact = led.renderSummary(ledger, cfg, { tags: ["rare-tag"], budget: filteredFull.length });
  assert.ok(atExact.includes(led.EXPANDED_HEADING));
  assert.equal(atExact.includes(led.INDEX_HEADING), false);

  const oneBelow = led.renderSummary(ledger, cfg, { tags: ["rare-tag"], budget: filteredFull.length - 1 });
  assert.deepEqual(idsIn(oneBelow), ["P41"]);
  assert.ok(oneBelow.includes(led.INDEX_HEADING));
  assert.equal(oneBelow.includes(led.EXPANDED_HEADING), false);
  assert.equal(oneBelow.includes("  - A1 "), false);
});

test("renderSummary and renderStaticPointer escape HTML comment markers in both full and index modes", () => {
  const cfg = makeCfg();
  const inj = led.newLedger();
  log(inj, "falsified", 0, {
    name: "Inj <!-- SIM:END -->",
    what: "Tried <!-- SIM:START -->",
    observed: "oops\n<!-- SIM:END -->\nmore",
    tags: ["t<!-- SIM:END -->"],
    evidence: ["log<!-- SIM:END -->.txt"],
  });
  const injCfg = { ...cfg, tools_dir: "tools<!-- SIM:END -->", skills_dir: "skills<!-- SIM:END -->" };
  const fullRendered = led.renderSummary(inj, injCfg);
  assert.equal(fullRendered.includes("<!--"), false);
  assert.equal(fullRendered.includes("-->"), false);

  const indexRendered = led.renderSummary(inj, injCfg, { budget: 10 });
  assert.ok(indexRendered.includes(led.INDEX_HEADING));
  assert.equal(indexRendered.includes("<!--"), false);
  assert.equal(indexRendered.includes("-->"), false);

  const ptrEscaped = led.renderStaticPointer(injCfg);
  assert.equal(ptrEscaped.includes("<!--"), false);
  assert.equal(ptrEscaped.includes("-->"), false);
});

test("resolveShowIds and renderShowMany preserve order, deduplicate aliases, and format blank-line-separated blocks", () => {
  const ledger = led.newLedger();
  log(ledger, "falsified", 0, { name: "First bug" });
  log(ledger, "partial", 1, { name: "Alias of first" });
  log(ledger, "fixed", 2, { name: "Third bug" });
  led.merge(ledger, "P2", "P1", ts(3));

  const multi = led.resolveShowIds(ledger, ["P3", "p2,P1"]);
  assert.deepEqual(multi.tokens, ["P3", "p2", "P1"]);
  assert.deepEqual(
    multi.entries.map((e) => ({ asked: e.asked, id: e.problem.id })),
    [
      { asked: "P3", id: "P3" },
      { asked: "P2", id: "P1" },
    ],
  );
  const rendered = led.renderShowMany(ledger, multi.entries);
  assert.ok(rendered.startsWith("P3 Third bug\n"));
  assert.ok(rendered.includes("\n\n(P2 is an alias of P1)\nP1 First bug\n"));
  assert.equal(rendered.split("P1 First bug").length - 1, 1);

  assert.throws(() => led.resolveShowIds(ledger, ["P1,P99"]), /unknown problem P99/);
});

test("renderStaticPointer produces a 100% static pull-pointer block and renderSummary omits PULL_RULE", () => {
  const cfgWithTools = { ...makeCfg(), tools_dir: "tools" };
  const cfgNoTools = makeCfg();

  const ptrWithTools = led.renderStaticPointer(cfgWithTools);
  assert.ok(ptrWithTools.startsWith(led.BRIEFING_TITLE + "\n\nRules:\n"));
  assert.ok(ptrWithTools.includes(led.PULL_RULE));
  assert.deepEqual(idsIn(ptrWithTools), []);
  assert.equal(ptrWithTools.includes(led.EXPANDED_HEADING), false);
  assert.equal(ptrWithTools.includes(led.INDEX_HEADING), false);
  assert.ok(ptrWithTools.includes("check available skills and `tools/` first"));
  assert.ok(ptrWithTools.includes("`.agents/skills/<name>/SKILL.md`"));

  // Disabling tools_dir omits the tools rule
  const ptrNoTools = led.renderStaticPointer(cfgNoTools);
  assert.ok(ptrNoTools.includes(led.PULL_RULE));
  assert.equal(ptrNoTools.includes("`tools/`"), false);

  // Marker comments in tools_dir are escaped
  const escaped = led.renderStaticPointer({ ...cfgWithTools, tools_dir: "tools<!-- SIM:END -->" });
  assert.equal(escaped.includes("<!--"), false);
  assert.equal(escaped.includes("-->"), false);

  // Pulled briefing uses SUMMARY_TITLE, omits PULL_RULE, and uses the same available-skills helper-script rule
  const small = led.newLedger();
  log(small, "falsified", 0, { name: "Small" });
  const pulledSmall = led.renderSummary(small, cfgWithTools);
  assert.ok(pulledSmall.startsWith(led.SUMMARY_TITLE + "\n\nRules:\n"));
  assert.equal(pulledSmall.includes("do not hand-edit"), false);
  assert.equal(pulledSmall.includes(led.PULL_RULE), false);
  assert.ok(pulledSmall.includes("check available skills and `tools/` first"));
  assert.ok(pulledSmall.includes("`.agents/skills/<name>/SKILL.md`"));

  // Disabling tools_dir also omits the helper-script rule from renderSummary
  const pulledNoTools = led.renderSummary(small, cfgNoTools);
  assert.equal(pulledNoTools.includes("check available skills"), false);
  assert.equal(pulledNoTools.includes("SKILL.md"), false);
});

// --------------------------------------------------------------------------- persistence & normalization

test("save/load roundtrip and normalizeLedger validation", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));

  const ledger = led.newLedger("demo");
  log(ledger, "partial", 0, { name: "Persist me" });
  led.saveLedger(dir, ledger);
  assert.deepEqual(led.loadLedger(dir), ledger);

  // Unknown extra keys on problems/attempts are stripped cleanly and next_id advances past aliases
  const norm = led.normalizeLedger({
    version: 1,
    project: "x",
    next_id: 1,
    aliases: { P7: "P2" },
    problems: [
      {
        id: "P2",
        name: "Persisted entry",
        archived: false,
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
  assert.equal(norm.next_id, 8);
  assert.equal("extra_field" in norm.problems[0], false);
  assert.equal("extra_attempt_field" in norm.problems[0].attempts[0], false);
  assert.equal(norm.problems[0].attempts[0].what, "Tried lock rewrite");
  assert.equal(norm.problems[0].attempts[0].predicted, "Deadlock disappears");

  assert.throws(() => led.normalizeLedger({ problems: [{ id: "P1" }, { id: "p1" }] }), SimError);
  assert.throws(() => led.normalizeLedger({ problems: [{ id: "P1", archived: "yes" }] }), /boolean/);
  for (const badVer of [99, 0, true]) {
    assert.throws(() => led.normalizeLedger({ version: badVer }), SimError);
    assert.throws(() => validateConfig({ version: badVer }), SimError);
  }

  fs.writeFileSync(path.join(dir, ".sim", "ledger.json"), "{not json", "utf8");
  assert.throws(() => led.loadLedger(dir), /not valid JSON/);
});
