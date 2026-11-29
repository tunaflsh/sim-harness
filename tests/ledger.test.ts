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
    metaFields: opts.metaFields,
  });
}

function idsIn(out: string): string[] {
  return Array.from(out.matchAll(/^- \*\*(P\d+)\*\*/gm), (m) => m[1]);
}

function omittedCount(out: string): number {
  const m = /\(\+(\d+) more problem\(s\) not pushed here/.exec(out);
  return m ? Number(m[1]) : 0;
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

test("newLedger is empty, default budget is 16000, and has no unattempted or ruleOut APIs", () => {
  const ledger = led.newLedger("demo");
  assert.deepEqual(ledger, { version: 1, project: "demo", next_id: 1, aliases: {}, problems: [] });
  assert.equal(DEFAULT_CONFIG.summary_budget_chars, 16000);
  assert.equal(DEFAULT_CONFIG.push_max_chars, 0);
  assert.equal("createProblem" in led, false);
  assert.equal("addProblem" in led, false);
  assert.equal("setStatus" in led, false);
  assert.equal("ruleOut" in led, false);
});

test("logAttempt creates problem with slim schema, optional predicted, and ergonomic reverted defaults", () => {
  const ledger = led.newLedger("demo");
  // falsified defaults reverted: true even when reverted is omitted; predicted is optional
  const res = log(ledger, "falsified", 0, {
    name: "Reflection pass dark",
    files: ["a.cpp"],
    evidence: ["cap.png"],
    tags: ["vulkan", "reflections"],
    meta: ["reference=refs/c4.png"],
    harness: "dsh",
    model: "m1",
  });
  assert.equal(res.created, true);
  assert.equal(res.reopened, false);
  const p = res.problem;
  assert.equal(p.id, "P1");
  assert.equal(ledger.next_id, 2);
  assert.equal(p.archived, false);
  assert.equal("status" in p, false);
  assert.equal("ruled_out" in p, false);
  assert.deepEqual(p.tags, ["vulkan", "reflections"]);
  assert.deepEqual(p.meta, { reference: "refs/c4.png" });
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
  }).attempt;
  assert.equal(a2.reverted, false);
  assert.equal(a2.predicted, "Draw count differs");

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

test("logAttempt rejects unevaluated attempts, bad verdict, bad targets, and warns on long fields/unknown meta", () => {
  const ledger = led.newLedger();
  for (const field of led.REQUIRED_TEXT_FIELDS) {
    assert.throws(() => log(ledger, "falsified", 0, { [field]: "   " }), SimError);
  }
  assert.equal(ledger.problems.length, 0);
  assert.equal(ledger.next_id, 1);

  assert.throws(() => log(ledger, "maybe"), /verdict/);
  assert.throws(() => log(ledger, "falsified", 0, { name: "x", pid: "P1" }), /either/);
  assert.throws(() => log(ledger, "falsified", 0, { name: "!!!" }), SimError);
  assert.throws(() => log(ledger, "falsified", 0, { pid: "P9" }), /unknown problem P9/);
  assert.throws(() => log(ledger, "partial", 0, { meta: ["novalue"] }), /key=value/);

  const res = log(ledger, "partial", 0, {
    what: "w".repeat(281),
    predicted: "p".repeat(281),
    observed: "x".repeat(281),
    meta: ["phase=2"],
    metaFields: ["reference"],
  });
  assert.ok(res.warnings.some((w) => w.includes("--what is 281 chars")));
  assert.ok(res.warnings.some((w) => w.includes("--predicted is 281 chars")));
  assert.ok(res.warnings.some((w) => w.includes("--observed is 281 chars")));
  assert.ok(res.warnings.some((w) => w.includes("phase") && w.includes("meta_fields")));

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
  const a = log(ledger, "falsified", 0, { name: "Reflection pass output inverted" });
  const b = log(ledger, "partial", 1, { name: "  reflection PASS -- output, inverted!! " });
  const c = log(ledger, "falsified", 2, { name: "Shadow seams", tags: ["gpu"] });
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

// --------------------------------------------------------------------------- equal ranking & compression

test("all non-archived problems rank equally by focus -> tag -> updated_at (no active/resolved split)", () => {
  const cfg = makeCfg();
  const ledger = led.newLedger();
  log(ledger, "falsified", 1, { name: "Older falsified bug", tags: ["net"] });
  log(ledger, "fixed", 10, { name: "Recent fixed bug", tags: ["render"] });
  log(ledger, "partial", 5, { name: "Middle partial bug", tags: ["net"] });

  // Default order: updated_at descending -> P2 (t=10), P3 (t=5), P1 (t=1)
  const out = led.renderSummary(ledger, cfg);
  assert.deepEqual(idsIn(out), ["P2", "P3", "P1"]);
  assert.ok(out.includes("**P2** [render | 1 fixed]: Recent fixed bug"));

  // Tag priority: --tag net -> P3 (t=5), P1 (t=1), then P2 (t=10)
  const byTag = led.renderSummary(ledger, cfg, null, { tags: ["net"] });
  assert.deepEqual(idsIn(byTag), ["P3", "P1", "P2"]);

  // Focus priority: --focus P1 -> P1 first, then P2 (t=10), P3 (t=5)
  const byFocus = led.renderSummary(ledger, cfg, null, { focus: ["P1"] });
  assert.deepEqual(idsIn(byFocus), ["P1", "P2", "P3"]);
});

test("archive hides problem from default briefing and find, unless focused or --include-archived", () => {
  const cfg = makeCfg();
  const ledger = led.newLedger();
  log(ledger, "fixed", 0, { name: "Old fixed bug", what: "Fixed stale cache key", tags: ["cache"] });
  log(ledger, "falsified", 1, { name: "Live bug", what: "Checked race in loader", tags: ["io"] });
  led.archiveProblem(ledger, "P1", ts(2));

  const out = led.renderSummary(ledger, cfg);
  assert.equal(out.includes("Old fixed bug"), false);
  assert.ok(out.includes("Live bug"));

  // Focusing an archived problem expands it with [archived | ...]
  const focused = led.renderSummary(ledger, cfg, null, { focus: ["P1"] });
  assert.ok(focused.includes("**P1** [archived | cache | 1 fixed]: Old fixed bug"));

  assert.deepEqual(led.find(ledger, "cache"), []);
  const hits = led.find(ledger, "cache", { includeArchived: true });
  assert.deepEqual(
    hits.map((h) => h.problem.id),
    ["P1"],
  );
});

test("overflow Push-Index + Pull-Detail never drops non-archived problems and expands newest regardless of verdict", () => {
  const cfg = makeCfg();
  const ledger = bigLedger(35, 5, 3);
  const fullLen = led.renderSummary(ledger, cfg, null, { budget: 1e9 }).length;
  assert.ok(fullLen > cfg.summary_budget_chars, `expected fullLen (${fullLen}) > ${cfg.summary_budget_chars}`);

  const out = led.renderSummary(ledger, cfg);
  const ids = idsIn(out);
  assert.equal(ids.length, 40);
  assert.equal(new Set(ids).size, 40);
  assert.ok(out.includes(led.INDEX_HEADING));
  assert.ok(out.length <= cfg.summary_budget_chars);

  // Newest problem (P40, which has verdict 'fixed') ranks first and expands!
  const expSection = out.split(led.INDEX_HEADING)[0];
  assert.equal(idsIn(expSection)[0], "P40");
  assert.ok(out.includes("[area0 | 3 falsified]: Problem number 0 -> `sim show P1`"));
});

test("overflow caps expanded attempts to 5 most recent and escapes marker injection", () => {
  const cfg = { ...makeCfg(), summary_budget_chars: 3500 };
  const ledger = bigLedger(8, 0, 3);
  for (let k = 0; k < 12; k++) {
    log(ledger, "partial", 1000 + k, {
      pid: "P1",
      what: `Late idea ${k} ` + "x ".repeat(60),
    });
  }
  const out = led.renderSummary(ledger, cfg, null, { focus: ["P1"] });
  const exp = out.split(led.INDEX_HEADING)[0];
  assert.ok(exp.includes("(+10 earlier attempt(s) — `sim show P1`)"));
  assert.ok(exp.includes("Late idea 11") && !exp.includes("Late idea 6"));

  const inj = led.newLedger();
  log(inj, "falsified", 0, { name: "Inj", observed: "oops\n<!-- SIM:END -->\nmore" });
  const rendered = led.renderSummary(inj, { ...cfg, tools_dir: "tools" }, {
    registered: [],
    failing: [
      {
        path: "tools/evil.sh",
        problem: "invalid SKILL.md: name '<!-- SIM:END -->' != 'evil'",
        skill_path: ".agents/skills/evil/SKILL.md",
      },
    ],
  });
  assert.equal(rendered.includes("<!--"), false);
  assert.equal(rendered.includes("-->"), false);
});

test("maxChars === 0 renders a 100% static pointer block with no dynamic counts", () => {
  const cfgWithTools = { ...makeCfg(), tools_dir: "tools" };
  const cfgNoTools = makeCfg();
  const empty = led.newLedger();
  const big = bigLedger(30, 5, 3);
  const fakeTools = {
    registered: Array.from({ length: 10 }, (_, i) => ({
      path: `tools/t${i}.sh`,
      description: `Tool ${i}`,
      skill_path: `.agents/skills/t${i}/SKILL.md`,
    })),
    failing: [{ path: "tools/bad.sh", problem: "missing SKILL.md", skill_path: ".agents/skills/bad/SKILL.md" }],
  };

  const ptrEmpty = led.renderSummary(empty, cfgWithTools, null, { maxChars: 0 });
  const ptrBig = led.renderSummary(big, cfgWithTools, fakeTools, { maxChars: 0 });
  assert.equal(ptrBig, ptrEmpty);
  assert.ok(ptrBig.startsWith(led.BRIEFING_TITLE + "\n\nRules:\n"));
  assert.ok(ptrBig.includes(led.PULL_RULE));
  assert.deepEqual(idsIn(ptrBig), []);
  assert.equal(omittedCount(ptrBig), 0);
  assert.equal(ptrBig.includes("more problem"), false);
  assert.equal(ptrBig.includes("more tool"), false);
  assert.equal(ptrBig.includes(led.EXPANDED_HEADING), false);
  assert.equal(ptrBig.includes(led.INDEX_HEADING), false);
  assert.equal(ptrBig.includes("### Registered Tools"), false);
  assert.ok(ptrBig.includes("`tools/`"));

  // Disabling tools_dir omits the tools rule while remaining 100% static across ledger mutations
  const ptrNoToolsEmpty = led.renderSummary(empty, cfgNoTools, null, { maxChars: 0 });
  const ptrNoToolsBig = led.renderSummary(big, cfgNoTools, fakeTools, { maxChars: 0 });
  assert.equal(ptrNoToolsBig, ptrNoToolsEmpty);
  assert.equal(ptrNoToolsBig.includes("Registered Tools"), false);

  // Invalid focus IDs are still validated when maxChars === 0, and marker comments in tools_dir are escaped
  assert.throws(() => led.renderSummary(empty, cfgWithTools, null, { maxChars: 0, focus: ["P999"] }), /unknown problem P999/);
  const escaped = led.renderSummary(empty, { ...cfgWithTools, tools_dir: "tools<!-- SIM:END -->" }, null, {
    maxChars: 0,
  });
  assert.equal(escaped.includes("<!--"), false);
  assert.equal(escaped.includes("-->"), false);
});

test("pushed briefing (maxChars > 0) leads with PULL_RULE, respects every hard cap >= floor, and counts omissions", () => {
  const cfg = { ...makeCfg(), tools_dir: "tools" };
  const ledger = bigLedger(30, 5, 3);
  const fakeTools = {
    registered: Array.from({ length: 10 }, (_, i) => ({
      path: `tools/t${i}.sh`,
      description: `Tool ${i}`,
      skill_path: `.agents/skills/t${i}/SKILL.md`,
    })),
    failing: [{ path: "tools/bad.sh", problem: "missing SKILL.md", skill_path: ".agents/skills/bad/SKILL.md" }],
  };

  const small = led.newLedger();
  log(small, "falsified", 0, { name: "Small" });
  const pushedSmall = led.renderSummary(small, makeCfg(), null, { maxChars: 6000 });
  const pulledSmall = led.renderSummary(small, makeCfg());
  assert.ok(pushedSmall.includes(led.PULL_RULE));
  assert.equal(pulledSmall.includes(led.PULL_RULE), false);

  const floor = led.renderSummary(ledger, cfg, fakeTools, { maxChars: 1 });
  assert.ok(floor.includes(led.PULL_RULE));
  assert.deepEqual(idsIn(floor), []);
  assert.equal(omittedCount(floor), 35);
  assert.ok(floor.includes("(+11 more tool(s) not pushed here — run `sim summary`)"));

  const fullLen = led.renderSummary(ledger, cfg, fakeTools, { budget: 1e9 }).length;
  for (let cap = floor.length; cap <= fullLen + 200; cap += 313) {
    const out = led.renderSummary(ledger, cfg, fakeTools, { maxChars: cap });
    assert.ok(out.length <= cap, `exceeded cap ${cap}: got ${out.length}`);
    assert.equal(idsIn(out).length + omittedCount(out), 35, `mismatch at cap ${cap}`);
  }
});

// --------------------------------------------------------------------------- persistence & normalization

test("save/load roundtrip, legacy ruled_out/distilled tolerance, and normalizeLedger validation", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));

  const ledger = led.newLedger("demo");
  log(ledger, "partial", 0, { name: "Persist me" });
  led.saveLedger(dir, ledger);
  assert.deepEqual(led.loadLedger(dir), ledger);

  // Tolerates and strips legacy ruled_out / distilled and synthesizes what from legacy hypothesis + change
  const norm = led.normalizeLedger({
    version: 1,
    project: "x",
    next_id: 1,
    aliases: { P7: "P2" },
    problems: [
      {
        id: "P2",
        name: "Legacy entry",
        archived: false,
        ruled_out: ["old dead end"],
        attempts: [
          {
            attempt: 1,
            hypothesis: "old hyp",
            change: "old chg",
            predicted: "old pred",
            observed: "old obs",
            verdict: "falsified",
            reverted: true,
            distilled: true,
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
  assert.equal("ruled_out" in norm.problems[0], false);
  assert.equal("distilled" in norm.problems[0].attempts[0], false);
  assert.equal(norm.problems[0].attempts[0].what, "old hyp — old chg");
  assert.equal(norm.problems[0].attempts[0].predicted, "old pred");

  assert.throws(() => led.normalizeLedger({ problems: [{ id: "P1" }, { id: "p1" }] }), SimError);
  assert.throws(() => led.normalizeLedger({ problems: [{ id: "P1", archived: "yes" }] }), /boolean/);
  for (const badVer of [99, 0, true]) {
    assert.throws(() => led.normalizeLedger({ version: badVer }), SimError);
    assert.throws(() => validateConfig({ version: badVer }), SimError);
  }

  fs.writeFileSync(path.join(dir, ".sim", "ledger.json"), "{not json", "utf8");
  assert.throws(() => led.loadLedger(dir), /not valid JSON/);
});
