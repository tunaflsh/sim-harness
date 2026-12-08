import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { runCli } from "../src/cli.js";
import { loadConfig } from "../src/config.js";
import * as sync from "../src/sync.js";
import {
  assertOk,
  copyToyProject,
  gitAvailable,
  makeSkill,
  makeTempDir,
  makeTool,
  rmDir,
  runCliSync,
  TOY_FIXTURE,
} from "./helpers.js";

const FIXTURE_PROSE = fs.readFileSync(path.join(TOY_FIXTURE, "AGENTS.md"), "utf8");

function blockOf(project: string): string {
  const text = fs.readFileSync(path.join(project, "AGENTS.md"), "utf8");
  const inner = sync.extractBlock(text);
  assert.ok(inner !== null, text);
  return inner;
}

function summaryOf(project: string, extraArgs: string[] = []): string {
  return assertOk(runCliSync(project, ["summary", ...extraArgs])).stdout;
}

function proseOutsideBlock(project: string): string {
  const text = fs.readFileSync(path.join(project, "AGENTS.md"), "utf8");
  const start = text.indexOf(sync.START);
  const end = text.indexOf(sync.END) + sync.END.length;
  return text.slice(0, start) + text.slice(end);
}

function queueArgs(
  opts: {
    name?: string;
    pid?: string;
    verdict?: string;
    i?: number;
    what?: string;
    predicted?: string;
    observed?: string;
    more?: string[];
  } = {},
): string[] {
  const i = opts.i ?? 0;
  const args = ["queue"];
  if (opts.pid) {
    args.push("--id", opts.pid);
  } else {
    args.push("--name", opts.name ?? `Problem ${i}`);
  }
  args.push(
    "--what",
    opts.what ?? `Approach ${i}`,
    "--observed",
    opts.observed ?? `Observed ${i}`,
    "--verdict",
    opts.verdict ?? "falsified",
  );
  if (opts.predicted !== undefined) {
    args.push("--predicted", opts.predicted);
  }
  if (opts.more) args.push(...opts.more);
  return args;
}

function recordAttempt(
  project: string | null,
  opts: {
    name?: string;
    pid?: string;
    verdict?: string;
    i?: number;
    what?: string;
    predicted?: string;
    observed?: string;
    more?: string[];
    reopen?: boolean;
  } = {},
  runOpts: { cwd?: string; env?: Record<string, string | undefined> } = {},
) {
  const queued = assertOk(runCliSync(project, queueArgs(opts), runOpts));
  const match = queued.stdout.match(/Queued (Q\d+)/);
  assert.ok(match, `expected Queued Q# in output, got: ${queued.stdout}`);
  const promoteArgs = ["promote", match[1]];
  if (opts.reopen) promoteArgs.push("--reopen");
  return assertOk(runCliSync(project, promoteArgs, runOpts));
}

test("AGENTS.md stays byte-identical with zero mtime change across all writes and tool changes", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);

  // Default init writes summary_budget_chars: 16000 and syncs the static pointer block once.
  const initOut = assertOk(runCliSync(p, ["init"])).stdout;
  assert.ok(initOut.includes("Initialized sim-harness") && initOut.includes("sync: AGENTS.md (updated)"));
  const cfg = JSON.parse(fs.readFileSync(path.join(p, ".sim", "config.json"), "utf8"));
  assert.equal(cfg.summary_budget_chars, 16000);

  const agentsPath = path.join(p, "AGENTS.md");
  const initialBlk = blockOf(p);
  assert.ok(initialBlk.includes("1. Call `summary` (`sim summary`) at task start and after compaction."));
  assert.equal(initialBlk.includes("### Recorded Problems"), false);

  // Backdate mtime so any rewrite would deterministically advance mtimeMs.
  const fixedTime = new Date(Date.now() - 60_000);
  fs.utimesSync(agentsPath, fixedTime, fixedTime);
  const initialBytes = fs.readFileSync(agentsPath);
  const initialStat = fs.statSync(agentsPath);

  const assertAgentsUntouched = (step: string, stdout?: string) => {
    assert.deepEqual(fs.readFileSync(agentsPath), initialBytes, `AGENTS.md bytes changed after ${step}`);
    const st = fs.statSync(agentsPath);
    assert.equal(st.mtimeMs, initialStat.mtimeMs, `AGENTS.md mtime changed after ${step}`);
    assert.equal(st.ino, initialStat.ino, `AGENTS.md inode changed after ${step}`);
    if (stdout !== undefined) {
      assert.equal(stdout.includes("synced AGENTS.md"), false, `unexpected sync message after ${step}: ${stdout}`);
    }
  };

  // 1. sim queue + sim promote (create + update)
  const q1 = assertOk(runCliSync(p, queueArgs({ name: "Cache invalidation bug", i: 1 })));
  assertAgentsUntouched("sim queue (create P1)", q1.stdout);
  const p1 = assertOk(runCliSync(p, ["promote", "Q1"]));
  assertAgentsUntouched("sim promote (create P1)", p1.stdout);
  const q2 = assertOk(runCliSync(p, queueArgs({ pid: "P1", verdict: "partial", i: 2 })));
  assertAgentsUntouched("sim queue (update P1)", q2.stdout);
  const p2 = assertOk(runCliSync(p, ["promote", "Q1"]));
  assertAgentsUntouched("sim promote (update P1)", p2.stdout);

  // 2. sim archive / sim archive --unarchive
  const arch = assertOk(runCliSync(p, ["archive", "P1"]));
  assertAgentsUntouched("sim archive", arch.stdout);
  const unarch = assertOk(runCliSync(p, ["archive", "P1", "--unarchive"]));
  assertAgentsUntouched("sim archive --unarchive", unarch.stdout);

  // 3. sim consolidate (non-destructive)
  recordAttempt(p, { name: "Duplicate cache bug", i: 3 });
  const consolidated = assertOk(
    runCliSync(p, ["consolidate", "P1", "P2", "--name", "Cache invalidation root cause"]),
  );
  assert.ok(consolidated.stdout.includes("Consolidated P1, P2 -> P3 (3 attempts); archived P1, P2"));
  assertAgentsUntouched("sim consolidate", consolidated.stdout);

  // 4. Adding a tool (undocumented, then documented) + sim check-tools
  makeTool(p, "diff-frames.sh", "#!/bin/sh\necho diff\n");
  const failTools = runCliSync(p, ["check-tools"]);
  assert.equal(failTools.status, 1);
  assertAgentsUntouched("adding undocumented tool + check-tools", failTools.stdout);

  makeSkill(p, "diff-frames", "Diff captured frames");
  const okTools = assertOk(runCliSync(p, ["check-tools"]));
  assertAgentsUntouched("documenting tool + check-tools", okTools.stdout);

  // 5. Re-running sim init reports AGENTS.md unchanged and leaves mtime untouched
  const synced = assertOk(runCliSync(p, ["init"]));
  assert.ok(synced.stdout.includes("sync: AGENTS.md (unchanged)"));
  assertAgentsUntouched("sim init");

  // Meanwhile `sim summary` pulls the full up-to-date ledger briefing (tools stay in check-tools / skills)
  const summary = assertOk(runCliSync(p, ["summary"])).stdout;
  assert.ok(summary.includes("Cache invalidation root cause (supersedes P1, P2)"));
  assert.equal(summary.includes("tools/diff-frames.sh"), false);
  assert.ok(okTools.stdout.includes("OK: 1 tool(s) documented in tools/."));
});

test("sync preserves bytes and mtime across CRLF AGENTS.md, peer GEMINI.md, and symlinked CLAUDE.md", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);

  // Convert AGENTS.md to CRLF and create a symlinked peer CLAUDE.md -> AGENTS.md
  const agentsPath = path.join(p, "AGENTS.md");
  fs.writeFileSync(agentsPath, FIXTURE_PROSE.replace(/\r?\n/g, "\r\n"), "utf8");
  const claudePath = path.join(p, "CLAUDE.md");
  fs.symlinkSync("AGENTS.md", claudePath);
  const geminiPath = path.join(p, "GEMINI.md");

  assertOk(
    runCliSync(p, [
      "init",
      "--sync-target",
      "AGENTS.md",
      "--sync-target",
      "CLAUDE.md",
      "--sync-target",
      "GEMINI.md",
    ]),
  );

  // Verify CRLF preserved in AGENTS.md and simulate CRLF checkout of GEMINI.md too
  const agentsText = fs.readFileSync(agentsPath, "utf8");
  assert.ok(agentsText.includes("\r\n") && !agentsText.replace(/\r\n/g, "").includes("\n"));
  fs.writeFileSync(geminiPath, fs.readFileSync(geminiPath, "utf8").replace(/\r?\n/g, "\r\n"), "utf8");

  const fixedTime = new Date(Date.now() - 60_000);
  fs.utimesSync(agentsPath, fixedTime, fixedTime);
  fs.utimesSync(geminiPath, fixedTime, fixedTime);
  const agentsBefore = { bytes: fs.readFileSync(agentsPath), st: fs.statSync(agentsPath) };
  const geminiBefore = { bytes: fs.readFileSync(geminiPath), st: fs.statSync(geminiPath) };

  const assertAllUntouched = (step: string) => {
    assert.deepEqual(fs.readFileSync(agentsPath), agentsBefore.bytes, `AGENTS.md bytes changed after ${step}`);
    assert.equal(fs.statSync(agentsPath).mtimeMs, agentsBefore.st.mtimeMs, `AGENTS.md mtime changed after ${step}`);
    assert.equal(fs.statSync(agentsPath).ino, agentsBefore.st.ino, `AGENTS.md inode changed after ${step}`);
    assert.equal(fs.lstatSync(claudePath).isSymbolicLink(), true, `CLAUDE.md symlink broken after ${step}`);
    assert.deepEqual(fs.readFileSync(geminiPath), geminiBefore.bytes, `GEMINI.md bytes changed after ${step}`);
    assert.equal(fs.statSync(geminiPath).mtimeMs, geminiBefore.st.mtimeMs, `GEMINI.md mtime changed after ${step}`);
    assert.equal(fs.statSync(geminiPath).ino, geminiBefore.st.ino, `GEMINI.md inode changed after ${step}`);
  };

  recordAttempt(p, { name: "CRLF peer invariance bug", i: 1 });
  assertAllUntouched("sim queue + sim promote");

  makeTool(p, "probe.sh", "#!/bin/sh\necho ok\n");
  makeSkill(p, "probe", "Probe helper");
  assertOk(runCliSync(p, ["check-tools"]));
  assertAllUntouched("tool addition + check-tools");

  const synced = assertOk(runCliSync(p, ["init"])).stdout;
  assert.ok(synced.includes("sync: AGENTS.md (unchanged)"));
  assert.ok(synced.includes("sync: CLAUDE.md (unchanged)"));
  assert.ok(synced.includes("sync: GEMINI.md (unchanged)"));
  assertAllUntouched("sim init");
});

test("full CLI E2E workflow: init -> queue/promote (--no-reverted) -> overflow -> tools -> archive/reopen -> re-init", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);

  const initOut = assertOk(
    runCliSync(p, ["init", "--summary-budget-chars", "2500"]),
  ).stdout;
  assert.ok(initOut.includes("Initialized sim-harness") && initOut.includes("sync: AGENTS.md (updated)"));
  assert.ok(fs.readFileSync(path.join(p, "AGENTS.md"), "utf8").startsWith(FIXTURE_PROSE));
  assert.ok(blockOf(p).includes("1. Call `summary` (`sim summary`) at task start and after compaction."));
  assert.ok(summaryOf(p).includes("(none yet"));

  // queue + promote falsified attempt: reverted defaults to true without passing --reverted
  const firstPromo = recordAttempt(p, {
    name: "Reflection pass output inverted and dark on case_04",
    i: 1,
    what: "Flipped projection Y suspecting missing Vulkan viewport Y-flip",
    predicted: "Reflections match reference orientation",
    more: [
      "--files",
      "src/app.py",
      "--evidence",
      "captures/p1_a1_diff.png",
      "--tags",
      "vulkan",
      "reflections",
      "--harness",
      "dsh",
      "--model",
      "deepseek-v4.1-flash-1017",
    ],
  });
  assert.ok(firstPromo.stdout.includes("Promoted Q1 -> Created P1: attempt 1 falsified (reverted)"));

  // falsified with --no-reverted keeps reverted: false
  const dup = recordAttempt(p, {
    name: "reflection pass output INVERTED and dark on case_04!",
    i: 2,
    what: "Added reflection draw counter for diagnostics",
    more: ["--no-reverted"],
  });
  assert.ok(dup.stdout.includes("Promoted Q1 -> Updated P1: attempt 2 falsified"));
  assert.equal(dup.stdout.includes("(reverted)"), false);

  // Passing both --reverted and --no-reverted fails cleanly
  assert.equal(
    runCliSync(p, queueArgs({ pid: "P1", i: 99, more: ["--reverted", "--no-reverted"] })).status,
    2,
  );

  let s = summaryOf(p);
  assert.ok(
    s.includes(
      "- **P1** [vulkan, reflections | 2 falsified]: " +
        "Reflection pass output inverted and dark on case_04",
    ),
  );
  assert.ok(s.includes("A1 ✗ falsified (reverted): Flipped projection Y"));
  assert.ok(s.includes("A2 ✗ falsified: Added reflection draw counter"));
  assert.ok(s.includes("`captures/p1_a1_diff.png`"));
  assert.equal(proseOutsideBlock(p).trimEnd(), FIXTURE_PROSE.trimEnd());

  const show = assertOk(runCliSync(p, ["find", "--id", "p1"])).stdout;
  assert.ok(show.includes("#1 falsified (reverted)"));
  assert.ok(show.includes("#2 falsified —"));
  assert.ok(show.includes("predicted: Reflections match reference orientation"));
  assert.ok(show.includes("harness=dsh model=deepseek-v4.1-flash-1017"));
  assert.ok(show.includes("evidence: captures/p1_a1_diff.png"));

  // Combining --id with search filters fails cleanly
  assert.equal(runCliSync(p, ["find", "--id", "P1", "reflection"]).status, 2);
  assert.equal(runCliSync(p, ["find", "--id", "P1", "--tag", "vulkan"]).status, 2);
  assert.equal(runCliSync(p, ["find", "--id", "P1", "--verdict", "falsified"]).status, 2);

  // Over-budget summary switches ALL non-archived problems to 1-line index entries
  for (let i = 2; i <= 25; i++) {
    recordAttempt(p, {
      name: `Distinct problem ${i}`,
      i,
      what: `Approach ${i} ` + "with plenty of supporting detail ".repeat(4),
    });
  }
  s = summaryOf(p);
  const ids = Array.from(s.matchAll(/^- \*\*(P\d+)\*\*/gm), (m) => m[1]);
  assert.deepEqual(
    ids.sort((a, c) => Number(a.slice(1)) - Number(c.slice(1))),
    Array.from({ length: 25 }, (_, i) => `P${i + 1}`),
  );
  assert.ok(s.includes("### Recorded Problems (index)"));
  assert.equal(s.includes("### Recorded Problems\n"), false);
  assert.equal(s.includes("  - A1 "), false);
  assert.ok(s.includes("exceeded budget (2500 chars)"));
  assert.ok(
    s.includes(
      "- **P1** [vulkan, reflections | 2 falsified]: " +
        "Reflection pass output inverted and dark on case_04 -> `sim find --id P1`",
    ),
  );

  // Filtering an over-budget ledger with --tag returns full mode when the subset fits budget
  const byTag = summaryOf(p, ["--tag", "vulkan"]);
  assert.ok(byTag.includes("### Recorded Problems\n"));
  assert.ok(byTag.includes("Flipped projection Y"));
  assert.equal(byTag.includes("Distinct problem 2"), false);

  // Multi-ID `sim find --id` (repeatable --id text, comma-separated JSON, single-ID JSON preserved)
  const singleJson = JSON.parse(assertOk(runCliSync(p, ["find", "--id", "P1", "--json"])).stdout);
  assert.equal(Array.isArray(singleJson), false);
  assert.equal(singleJson.id, "P1");

  const multiText = assertOk(runCliSync(p, ["find", "--id", "P2", "--id", "P1"])).stdout;
  assert.ok(multiText.startsWith("P2 Distinct problem 2\n"));
  assert.ok(multiText.includes("\n\nP1 Reflection pass output inverted and dark on case_04\n"));

  const multiJson = JSON.parse(assertOk(runCliSync(p, ["find", "--id", "P1,P2", "--json"])).stdout);
  assert.equal(Array.isArray(multiJson), true);
  assert.deepEqual(
    multiJson.map((x: { id: string }) => x.id),
    ["P1", "P2"],
  );
  assert.equal(runCliSync(p, ["find", "--id", ","]).status, 2);

  // Tool gate (verified via check-tools, not duplicated in summary)
  makeTool(p, "capture-frame.py", "#!/usr/bin/env python3\nprint('capture')\n");
  const failTools = runCliSync(p, ["check-tools"]);
  assert.equal(failTools.status, 1);
  assert.ok(failTools.stdout.includes("[FAIL] tools/capture-frame.py: missing .agents/skills/capture-frame/SKILL.md"));
  assert.equal(summaryOf(p).includes("UNDOCUMENTED"), false);
  assert.equal(summaryOf(p).includes("tools/capture-frame.py"), false);

  makeSkill(p, "capture-frame", "Capture frame & diff against reference");
  const okTools = assertOk(runCliSync(p, ["check-tools"]));
  assert.ok(okTools.stdout.includes("OK: 1 tool(s) documented in tools/."));
  const summaryWithTool = summaryOf(p);
  assert.equal(summaryWithTool.includes("tools/capture-frame.py"), false);
  assert.equal(summaryWithTool.includes("UNDOCUMENTED"), false);

  // Archive -> hidden from briefing, promote fails without --reopen, succeeds with --reopen
  assertOk(runCliSync(p, ["archive", "P1"]));
  assert.equal(summaryOf(p).includes("**P1**"), false);
  assert.equal(runCliSync(p, ["find", "reflection"]).status, 1);
  const found = assertOk(runCliSync(p, ["find", "reflection", "--include-archived"])).stdout;
  assert.ok(found.startsWith("P1 [archived | vulkan, reflections"));
  assert.ok(assertOk(runCliSync(p, ["find", "--id", "P1"])).stdout.startsWith("P1 [archived]"));

  assertOk(runCliSync(p, queueArgs({ pid: "P1", verdict: "regressed", i: 99 })));
  const blocked = runCliSync(p, ["promote", "Q1"]);
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /P1 is archived.*--reopen/);

  const reopened = assertOk(runCliSync(p, ["promote", "Q1", "--reopen"]));
  assert.ok(reopened.stdout.includes("Promoted Q1 -> Updated P1 (reopened): attempt 3 regressed"));
  assert.ok(summaryOf(p).includes("**P1**"));

  // Re-archive and explicitly unarchive
  assertOk(runCliSync(p, ["archive", "P1"]));
  assertOk(runCliSync(p, ["archive", "P1", "--unarchive"]));
  assert.ok(summaryOf(p).includes("**P1**"));

  // Prose survived and re-init sync is idempotent
  assert.equal(proseOutsideBlock(p).trimEnd(), FIXTURE_PROSE.trimEnd());
  const before = fs.readFileSync(path.join(p, "AGENTS.md"));
  assert.ok(assertOk(runCliSync(p, ["init"])).stdout.includes("sync: AGENTS.md (unchanged)"));
  assert.deepEqual(fs.readFileSync(path.join(p, "AGENTS.md")), before);
});

test("consolidate, lineage pointers, env provenance, repeatable list flags, and subdirectory discovery", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);
  assertOk(runCliSync(p, ["init"]));

  recordAttempt(
    null,
    {
      name: "Loader crash",
      i: 1,
      more: [
        "--files",
        "a.py",
        "--files",
        "b.py",
        "c.py",
        "--evidence",
        "e1.png",
        "--evidence",
        "e2.png",
        "--tags",
        "t1",
        "--tags",
        "t2,t3",
      ],
    },
    { cwd: path.join(p, "src"), env: { SIM_HARNESS: "dsh", SIM_MODEL: "m-9" } },
  );
  recordAttempt(p, { name: "Crash in loader on start", i: 2 });
  const consolidated = assertOk(
    runCliSync(p, ["consolidate", "P1", "P2", "--name", "Startup loader race", "--tags", "startup"]),
  );
  assert.ok(consolidated.stdout.includes("Consolidated P1, P2 -> P3 (2 attempts); archived P1, P2"));

  // Promoting against archived source P2 fails with pointer to P3; promoting against P3 succeeds
  assertOk(runCliSync(p, queueArgs({ pid: "P2", verdict: "fixed", i: 3 })));
  const blockedP2 = runCliSync(p, ["promote", "Q1"]);
  assert.equal(blockedP2.status, 2);
  assert.match(blockedP2.stderr, /P2 is archived \(superseded by P3\)/);
  assertOk(runCliSync(p, ["promote", "Q1", "--dismiss"]));

  const onP3 = recordAttempt(p, { pid: "P3", verdict: "fixed", i: 3 });
  assert.ok(onP3.stdout.includes("Promoted Q1 -> Updated P3: attempt 3 fixed"));
  assert.ok(
    assertOk(runCliSync(p, ["find", "--id", "P2"])).stdout.startsWith(
      "P2 [archived -> P3] Crash in loader on start\nsuperseded by: P3",
    ),
  );

  // Multi-ID find --id deduplicates repeated IDs while preserving order
  recordAttempt(p, { name: "Separate renderer crash", i: 4 });
  const dedupText = assertOk(runCliSync(p, ["find", "--id", "P3", "--id", "P3", "--id", "P4"])).stdout;
  assert.ok(dedupText.startsWith("P3 Startup loader race\nsupersedes: P1, P2\n"));
  assert.equal(dedupText.split("P3 Startup loader race").length - 1, 1);
  assert.ok(dedupText.includes("\n\nP4 Separate renderer crash\n"));

  const dedupMultiJson = JSON.parse(
    assertOk(runCliSync(p, ["find", "--id", "P3,P3", "--id", "P4", "--json"])).stdout,
  );
  assert.deepEqual(
    dedupMultiJson.map((x: { id: string }) => x.id),
    ["P3", "P4"],
  );

  const ledger = JSON.parse(fs.readFileSync(path.join(p, ".sim", "ledger.json"), "utf8"));
  const p1 = ledger.problems.find((x: { id: string }) => x.id === "P1");
  const p3 = ledger.problems.find((x: { id: string }) => x.id === "P3");
  const a1 = p1.attempts[0];
  assert.deepEqual(a1.files, ["a.py", "b.py", "c.py"]);
  assert.deepEqual(a1.evidence, ["e1.png", "e2.png"]);
  assert.equal(a1.harness, "dsh");
  assert.equal(a1.model, "m-9");
  assert.deepEqual(p3.tags, ["t1", "t2", "t3", "startup"]);
});

test("sim summary pulls all problems while AGENTS.md stays static, and oversized AGENTS.md warns on init", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);
  assertOk(runCliSync(p, ["init"]));

  for (let i = 1; i <= 20; i++) {
    recordAttempt(p, { name: `Tracked problem ${i}`, i, what: `Approach ${i} ` + "detail ".repeat(20) });
  }
  const b = blockOf(p);
  assert.ok(b.includes("1. Call `summary` (`sim summary`) at task start and after compaction.") && !/- \*\*P\d+\*\*/.test(b));

  const summary = summaryOf(p);
  const ids = Array.from(summary.matchAll(/^- \*\*(P\d+)\*\*/gm), (m) => m[1]);
  assert.equal(ids.length, 20);
  assert.equal(summary.includes("Call `summary` (`sim summary`) at task start"), false);

  // Oversized AGENTS.md warns on init, while queue/promote leaves AGENTS.md untouched
  const agents = path.join(p, "AGENTS.md");
  fs.appendFileSync(agents, "\n## Huge appendix\n\n" + "lorem ipsum ".repeat(2600), "utf8");
  const syncRes = assertOk(runCliSync(p, ["init"]));
  assert.ok(syncRes.stdout.includes("sync: AGENTS.md (unchanged)"));
  assert.ok(syncRes.stderr.includes("warning: AGENTS.md is ") && syncRes.stderr.includes("> 24 KB"));
  const promoRes = recordAttempt(p, { name: "Still recorded", i: 21 });
  assert.ok(promoRes.stdout.includes("Created P21"));
  assert.equal(promoRes.stderr, "");
});

test("broken sync target fails sim init without affecting sim queue/promote, and reinit preserves ledger", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);
  assertOk(runCliSync(p, ["init", "--sync-target", "CLAUDE.md", "--sync-target", "AGENTS.md"]));
  fs.writeFileSync(path.join(p, "CLAUDE.md"), "<!-- SIM:START -->\nhalf\n", "utf8");

  const r = recordAttempt(p, { name: "Saved despite broken target", i: 1 });
  assert.ok(r.stdout.includes("Created P1"));
  assert.equal(r.stderr, "");
  assert.equal(runCliSync(p, ["init"]).status, 2);

  // Reinit with --force keeps ledger
  fs.unlinkSync(path.join(p, "CLAUDE.md"));
  const reinit = assertOk(runCliSync(p, ["init", "--force"]));
  assert.ok(reinit.stdout.includes("kept existing"));
  assert.ok(fs.readFileSync(path.join(p, ".sim", "ledger.json"), "utf8").includes("Saved despite broken target"));
});

test("interactive init requires TTY and supports defaults + custom answers", async (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);

  // Non-TTY fails cleanly without creating .sim/
  const nonTty = runCliSync(p, ["init", "-i"]);
  assert.equal(nonTty.status, 2);
  assert.ok(nonTty.stderr.includes("needs a terminal"));
  assert.equal(fs.existsSync(path.join(p, ".sim")), false);

  const runInteractive = async (answers: string[]) => {
    let idx = 0;
    let out = "";
    let err = "";
    const rc = await runCli(["-C", p, "init", "-i"], {
      isTTY: true,
      stdout: (s) => (out += s),
      stderr: (s) => (err += s),
      ask: async () => {
        if (idx >= answers.length) throw new Error("EOF");
        return answers[idx++];
      },
    });
    return { rc, out, err };
  };

  // All defaults
  const d = await runInteractive(["", "", "", "", "", ""]);
  assert.equal(d.rc, 0, d.err);
  assert.ok(d.out.includes("Initialized sim-harness"));
  const defaultCfg = JSON.parse(fs.readFileSync(path.join(p, ".sim", "config.json"), "utf8"));
  assert.equal(defaultCfg.summary_budget_chars, 16000);
  assert.deepEqual(defaultCfg.sync_targets, ["AGENTS.md"]);

  // Custom answers
  const c = await runInteractive([
    "none",
    "custom/skills",
    "warn",
    "4200",
    "local",
    "AGENTS.md,CLAUDE.md",
  ]);
  assert.equal(c.rc, 0, c.err);
  const cfg = JSON.parse(fs.readFileSync(path.join(p, ".sim", "config.json"), "utf8"));
  assert.equal(cfg.tools_dir, "");
  assert.equal(cfg.skills_dir, "custom/skills");
  assert.equal(cfg.tool_gate_mode, "warn");
  assert.equal(cfg.summary_budget_chars, 4200);
  assert.equal(cfg.vcs_mode, "local");
  assert.deepEqual(cfg.sync_targets, ["AGENTS.md", "CLAUDE.md"]);
});

test("CLI rejects unknown flags and strips unrecognized extra keys from .sim/config.json", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);

  const badInit = runCliSync(p, ["init", "--unknown-flag"]);
  assert.equal(badInit.status, 2);
  assert.match(badInit.stderr, /unknown option/);
  assert.equal(fs.existsSync(path.join(p, ".sim")), false);

  assertOk(runCliSync(p, ["init"]));
  const badCheck = runCliSync(p, ["check-tools", "--unknown-flag"]);
  assert.equal(badCheck.status, 2);
  assert.match(badCheck.stderr, /unknown option/);

  // Unrecognized extra keys in .sim/config.json are ignored on load and stripped when re-saved
  const cfgPath = path.join(p, ".sim", "config.json");
  const rawCfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
  rawCfg.extra_unknown_key = 42;
  fs.writeFileSync(cfgPath, JSON.stringify(rawCfg, null, 2) + "\n", "utf8");

  const loaded = loadConfig(p) as unknown as Record<string, unknown>;
  assert.equal("extra_unknown_key" in loaded, false);
  assertOk(runCliSync(p, ["summary"]));

  // Re-running `sim init` rewrites config.json without extra unknown keys and supports --tools-ignore
  assertOk(runCliSync(p, ["init", "--tools-ignore", "common_*", "--tools-ignore", "*.tmp"]));
  const rewritten = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
  assert.equal("extra_unknown_key" in rewritten, false);
  assert.deepEqual(rewritten.tools_ignore, ["common_*", "*.tmp"]);
});

test("CLI init emits a non-fatal warning for undocumented tools and no warning when clean", (t) => {
  // 1. Fresh repo that ALREADY has an undocumented script before first `sim init`
  const dirty = makeTempDir();
  t.after(() => rmDir(dirty));
  copyToyProject(dirty);
  makeTool(dirty, "preexisting.py", "print('ok')\n");
  const firstDirtyInit = assertOk(runCliSync(dirty, ["init"]));
  assert.ok(firstDirtyInit.stdout.includes("Initialized sim-harness"));
  assert.ok(firstDirtyInit.stderr.includes("warning: Undocumented tool(s) in tools/: preexisting."));

  // Malformed SKILL.md frontmatter still emits a non-fatal warning with the validation reason
  const badSkillPath = path.join(dirty, ".agents", "skills", "preexisting", "SKILL.md");
  fs.mkdirSync(path.dirname(badSkillPath), { recursive: true });
  fs.writeFileSync(badSkillPath, "# Missing frontmatter\n", "utf8");
  const malformedInit = assertOk(runCliSync(dirty, ["init"]));
  assert.ok(malformedInit.stderr.includes("warning: Undocumented tool(s) in tools/: preexisting (invalid SKILL.md:"));

  // Combined sync failure + undocumented tool: exits 2 and emits BOTH sync error and tool warning
  const brokenSyncDir = path.join(dirty, "broken-target");
  fs.mkdirSync(brokenSyncDir, { recursive: true });
  const combinedFail = runCliSync(dirty, ["init", "--sync-target", "broken-target"]);
  assert.equal(combinedFail.status, 2);
  assert.ok(combinedFail.stderr.includes("sync failed for broken-target:"));
  assert.ok(combinedFail.stderr.includes("warning: Undocumented tool(s) in tools/: preexisting (invalid SKILL.md:"));

  // 2. Clean repo (no scripts yet): no warning; then add tool -> warn; disable -> silent; document -> silent
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);

  const cleanInit = assertOk(runCliSync(p, ["init"]));
  assert.equal(cleanInit.stderr, "");

  makeTool(p, "legacy-check.py", "print('ok')\n");
  const warnInit = assertOk(runCliSync(p, ["init"]));
  assert.ok(warnInit.stdout.includes("Reconfigured sim-harness"));
  assert.ok(warnInit.stderr.includes("warning: Undocumented tool(s) in tools/: legacy-check."));

  // Disabling tools_dir emits no tool warning
  const disabledInit = assertOk(runCliSync(p, ["init", "--tools-dir", ""]));
  assert.equal(disabledInit.stderr, "");

  // Re-enabling tools_dir after documenting the tool emits no tool warning
  makeSkill(p, "legacy-check", "Run legacy check");
  const docInit = assertOk(runCliSync(p, ["init", "--tools-dir", "tools"]));
  assert.equal(docInit.stderr, "");
});

test("CLI queue -> find --id Q# -> promote / dismiss lifecycle (default summary hides queue)", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);
  assertOk(runCliSync(p, ["init"]));

  // Removed commands fail cleanly
  const badLog = runCliSync(p, ["log"]);
  assert.equal(badLog.status, 2);
  assert.match(badLog.stderr, /unknown command/);
  const badShow = runCliSync(p, ["show", "P1"]);
  assert.equal(badShow.status, 2);
  assert.match(badShow.stderr, /unknown command/);

  // Queue Q1 awaiting feedback and Q2 with local verdict
  const q1 = assertOk(
    runCliSync(p, [
      "queue",
      "--name",
      "Onboarding tone",
      "--what",
      "Reframed /sim as design discussion",
      "--predicted",
      "Feels collaborative instead of a form",
      "--files",
      "skills/sim/SKILL.md",
      "--tags",
      "ux",
    ]),
  );
  assert.ok(q1.stdout.includes("Queued Q1 (new: Onboarding tone | awaiting feedback)"));

  const q2 = assertOk(
    runCliSync(p, [
      "queue",
      "--name",
      "Throwaway noise",
      "--what",
      "Minor typo experiment",
      "--observed",
      "Not worth keeping",
      "--verdict",
      "falsified",
    ]),
  );
  assert.ok(q2.stdout.includes("Queued Q2 (new: Throwaway noise | falsified)"));

  // Default summary hides unaccepted queue (workers never see pending queue); find search also excludes queue
  const defaultSum = assertOk(runCliSync(p, ["summary"])).stdout;
  assert.equal(defaultSum.includes("### Pending Queue"), false);
  assert.equal(defaultSum.includes("Q1"), false);
  assert.equal(defaultSum.includes("Onboarding tone"), false);
  assert.equal(runCliSync(p, ["find", "Onboarding"]).status, 1);

  // summary --include-queue shows both pending items; find --id Q1 prints full details
  const sumWithQueue = assertOk(runCliSync(p, ["summary", "--include-queue"])).stdout;
  assert.ok(sumWithQueue.includes("### Pending Queue"));
  assert.ok(sumWithQueue.includes("**Q1** [new: Onboarding tone | awaiting feedback]"));
  assert.ok(sumWithQueue.includes("**Q2** [new: Throwaway noise | ✗ falsified]"));

  const showQ1 = assertOk(runCliSync(p, ["find", "--id", "Q1"])).stdout;
  assert.ok(showQ1.includes("Q1 [queued | awaiting feedback] Onboarding tone"));
  assert.ok(showQ1.includes("predicted: Feels collaborative instead of a form"));

  // Promoting Q1 without observed/verdict fails; supplying them promotes Q1 into P1
  assert.equal(runCliSync(p, ["promote", "Q1"]).status, 2);
  const promo1 = assertOk(
    runCliSync(p, ["promote", "Q1", "--observed", "Confirmed in RTX repo onboarding", "--verdict", "fixed"]),
  );
  assert.ok(promo1.stdout.includes("Promoted Q1 -> Created P1: attempt 1 fixed"));

  // Dismissing Q2 cleans up .sim/queue.json and never writes to ledger
  const dismissed = assertOk(runCliSync(p, ["promote", "Q2", "--dismiss"]));
  assert.equal(dismissed.stdout.trim(), "Dismissed Q2");
  assert.equal(fs.existsSync(path.join(p, ".sim", "queue.json")), false);

  const sum2 = assertOk(runCliSync(p, ["summary", "--include-queue"])).stdout;
  assert.equal(sum2.includes("### Pending Queue"), false);
  assert.ok(sum2.includes("**P1** [ux | 1 fixed]: Onboarding tone"));
  assert.equal(sum2.includes("Throwaway noise"), false);

  // Passing --base-commit outside a git repository fails cleanly
  const nonGit = makeTempDir("sim-cli-nongit-");
  t.after(() => rmDir(nonGit));
  copyToyProject(nonGit, false);
  assertOk(runCliSync(nonGit, ["init"]));
  const nonGitCommit = runCliSync(nonGit, [
    "queue",
    "--name",
    "Non-git commit check",
    "--what",
    "Should fail commit verification",
    "--base-commit",
    "deadbeef",
  ]);
  assert.equal(nonGitCommit.status, 2);
  assert.match(nonGitCommit.stderr, /cannot verify 'base_commit' outside a git repository/);
});

test("CLI queue captures and verifies base_commit and tip_commit across multi-commit changes", (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const p = makeTempDir("sim-cli-git-");
  t.after(() => rmDir(p));
  copyToyProject(p, true);
  assertOk(runCliSync(p, ["init"]));

  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: p, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };

  git("add", ".");
  git("commit", "-q", "-m", "initial commit");
  const c1 = git("rev-parse", "HEAD");
  fs.writeFileSync(path.join(p, "step1.txt"), "one\n", "utf8");
  git("add", "step1.txt");
  git("commit", "-q", "-m", "step 1");
  const c2 = git("rev-parse", "HEAD");

  fs.writeFileSync(path.join(p, "step2.txt"), "two\n", "utf8");
  git("add", "step2.txt");
  git("commit", "-q", "-m", "step 2");
  const c3 = git("rev-parse", "HEAD");

  // Explicit multi-commit range using short hashes resolves & verifies to full 40-char SHAs
  assertOk(
    runCliSync(p, [
      "queue",
      "--name",
      "Multi-commit refactor",
      "--what",
      "Split pipeline across two commits",
      "--predicted",
      "Reduces latency",
      "--base-commit",
      c1.slice(0, 7),
      "--tip-commit",
      c3.slice(0, 7),
    ]),
  );

  const q1Json = JSON.parse(assertOk(runCliSync(p, ["find", "--id", "Q1", "--json"])).stdout);
  assert.equal(q1Json.base_commit, c1);
  assert.equal(q1Json.tip_commit, c3);
  assert.equal(q1Json.worktree, p);
  assert.ok(typeof q1Json.branch === "string" && q1Json.branch.length > 0);

  const q1Text = assertOk(runCliSync(p, ["find", "--id", "Q1"])).stdout;
  assert.ok(q1Text.includes(`base=${c1}`));
  assert.ok(q1Text.includes(`tip=${c3}`));
  assert.ok(q1Text.includes(`worktree: ${p}`));

  const sumQ = assertOk(runCliSync(p, ["summary", "--include-queue"])).stdout;
  assert.ok(sumQ.includes(`${c1.slice(0, 7)}..${c3.slice(0, 7)}`));

  // Invalid commit hash rejected cleanly
  const badHash = runCliSync(p, [
    "queue",
    "--name",
    "Bad hash",
    "--what",
    "Invalid sha",
    "--base-commit",
    "0000000000000000000000000000000000000000",
  ]);
  assert.equal(badHash.status, 2);
  assert.match(badHash.stderr, /invalid base_commit/);

  // Reversed base/tip (base not an ancestor of tip) rejected cleanly
  const reversed = runCliSync(p, [
    "queue",
    "--name",
    "Reversed range",
    "--what",
    "Swapped commits",
    "--base-commit",
    c3,
    "--tip-commit",
    c2,
  ]);
  assert.equal(reversed.status, 2);
  assert.match(reversed.stderr, /not an ancestor of tip_commit/);

  // sim promote --no-git promotes into ledger without touching git commits
  const promoNoGit = assertOk(
    runCliSync(p, ["promote", "Q1", "--no-git", "--observed", "Kept as-is", "--verdict", "falsified"]),
  );
  assert.ok(promoNoGit.stdout.includes("Promoted Q1 -> Created P1: attempt 1 falsified (reverted)"));
  assert.equal(fs.existsSync(path.join(p, "step1.txt")), true);
  assert.equal(fs.existsSync(path.join(p, "step2.txt")), true);

  // sim promote --dismiss (with default git enabled) removes multi-commit range for real (reset to c1)
  assertOk(
    runCliSync(p, [
      "queue",
      "--name",
      "Drop me via CLI",
      "--what",
      "Steps 1 and 2",
      "--base-commit",
      c1,
      "--tip-commit",
      c3,
    ]),
  );
  const dismissedGit = assertOk(runCliSync(p, ["promote", "Q1", "--dismiss"]));
  assert.ok(dismissedGit.stdout.includes("Dismissed Q1"));
  assert.ok(dismissedGit.stdout.includes(`git: removed ${c1.slice(0, 7)}..${c3.slice(0, 7)}`));
  assert.equal(git("rev-parse", "HEAD"), c1);
  assert.equal(fs.existsSync(path.join(p, "step1.txt")), false);
  assert.equal(fs.existsSync(path.join(p, "step2.txt")), false);

  // CLI --continue fails cleanly when no conflict is pending, or when combined with --no-git
  assert.equal(runCliSync(p, ["promote", "Q1", "--continue", "--no-git"]).status, 2);
});

test("CLI Git E2E: worktree cherry-pick, conflicts (--continue & abort), auto-chain, stacked rebase, merge reject, and upstream guard", (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }

  const root = makeTempDir("sim-cli-git-e2e-");
  t.after(() => rmDir(root));
  const originBare = path.join(root, "origin.git");
  const primary = path.join(root, "repo");

  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true" },
    });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed:\n${r.stdout}\n${r.stderr}`);
    return r.stdout.trim();
  };

  fs.mkdirSync(originBare, { recursive: true });
  git(originBare, "init", "--bare", "-q");
  fs.mkdirSync(primary, { recursive: true });
  git(primary, "init", "-q", "-b", "main");
  git(primary, "config", "user.email", "dev@example.com");
  git(primary, "config", "user.name", "Mock Dev");
  git(primary, "remote", "add", "origin", originBare);

  fs.writeFileSync(path.join(primary, "app.js"), "export const version = 1;\n", "utf8");
  assertOk(runCliSync(primary, ["init", "--tools-dir", ""]));
  git(primary, "add", ".");
  git(primary, "commit", "-q", "-m", "chore: baseline with SIM");
  git(primary, "push", "-q", "-u", "origin", "main");

  // 1. Linked worktree 2-commit cherry-pick + worktree/branch cleanup
  const wtA = path.join(root, "wt-a");
  git(primary, "worktree", "add", "-q", "-b", "feat/a", wtA);
  fs.writeFileSync(path.join(wtA, "a1.js"), "export const a1 = 1;\n", "utf8");
  git(wtA, "add", "a1.js");
  git(wtA, "commit", "-q", "-m", "feat: add a1");
  fs.writeFileSync(path.join(wtA, "a2.js"), "export const a2 = 2;\n", "utf8");
  git(wtA, "add", "a2.js");
  git(wtA, "commit", "-q", "-m", "feat: add a2");

  assertOk(
    runCliSync(wtA, [
      "queue",
      "--name",
      "Feature A",
      "--what",
      "Added a1 and a2",
      "--observed",
      "Passes tests",
      "--verdict",
      "fixed",
    ]),
  );
  const pA = assertOk(runCliSync(primary, ["promote", "Q1"]));
  assert.ok(pA.stdout.includes("git: cherry-picked "));
  assert.ok(pA.stdout.includes(`git: removed worktree ${wtA}`));
  assert.ok(pA.stdout.includes("git: deleted branch feat/a"));
  assert.equal(fs.existsSync(path.join(primary, "a1.js")), true);
  assert.equal(fs.existsSync(path.join(primary, "a2.js")), true);
  assert.equal(fs.existsSync(wtA), false);

  // 2. Cherry-pick conflict -> manual abort detection on --continue -> re-run -> resolve + sim promote Q1 --continue
  const wtB = path.join(root, "wt-b");
  git(primary, "worktree", "add", "-q", "-b", "feat/b", wtB);
  fs.writeFileSync(path.join(wtB, "app.js"), "export const version = 2;\n", "utf8");
  git(wtB, "add", "app.js");
  git(wtB, "commit", "-q", "-m", "feat: bump version to 2");

  fs.writeFileSync(path.join(primary, "app.js"), "export const version = 1.5;\n", "utf8");
  git(primary, "add", "app.js");
  git(primary, "commit", "-q", "-m", "fix: bump version to 1.5");

  assertOk(runCliSync(wtB, ["queue", "--name", "Version bump", "--what", "Bumped version to 2"]));
  const confB1 = runCliSync(primary, [
    "promote",
    "Q1",
    "--observed",
    "Resolved conflict",
    "--verdict",
    "fixed",
  ]);
  assert.equal(confB1.status, 2);
  assert.match(confB1.stderr, /cherry-pick conflict while landing Q1/);

  // Simulate manual abort: --continue detects abort and clears pending_git_op cleanly
  git(primary, "cherry-pick", "--abort");
  const abortedCont = runCliSync(primary, ["promote", "Q1", "--continue"]);
  assert.equal(abortedCont.status, 2);
  assert.match(abortedCont.stderr, /appears to have been aborted/);

  // Re-run promote Q1 -> hits conflict again -> resolve + git add -> sim promote Q1 --continue succeeds!
  const confB2 = runCliSync(primary, [
    "promote",
    "Q1",
    "--observed",
    "Resolved conflict",
    "--verdict",
    "fixed",
  ]);
  assert.equal(confB2.status, 2);
  fs.writeFileSync(path.join(primary, "app.js"), "export const version = 2.5;\n", "utf8");
  git(primary, "add", "app.js");
  const contB = assertOk(runCliSync(primary, ["promote", "Q1", "--continue"]));
  assert.ok(contB.stdout.includes("Promoted Q1 -> Created P2: attempt 1 fixed"));
  assert.ok(contB.stdout.includes(`git: removed worktree ${wtB}`));
  assert.equal(fs.existsSync(wtB), false);

  // 3. Auto-chained shared linked worktree + out-of-order cherry-pick (Q2 first, Q1 falsified)
  const wtC = path.join(root, "wt-c");
  git(primary, "worktree", "add", "-q", "-b", "feat/c", wtC);
  fs.writeFileSync(path.join(wtC, "bad.js"), "export const bad = 1;\n", "utf8");
  git(wtC, "add", "bad.js");
  git(wtC, "commit", "-q", "-m", "exp: bad");
  const c1 = git(wtC, "rev-parse", "HEAD");
  assertOk(
    runCliSync(wtC, [
      "queue",
      "--name",
      "Bad C1",
      "--what",
      "Added bad.js",
      "--observed",
      "Regressed",
      "--verdict",
      "falsified",
    ]),
  );

  fs.writeFileSync(path.join(wtC, "good.js"), "export const good = 1;\n", "utf8");
  git(wtC, "add", "good.js");
  git(wtC, "commit", "-q", "-m", "feat: good");
  assertOk(
    runCliSync(wtC, [
      "queue",
      "--name",
      "Good C2",
      "--what",
      "Added good.js",
      "--observed",
      "Improved",
      "--verdict",
      "fixed",
    ]),
  );

  const qC2 = JSON.parse(assertOk(runCliSync(primary, ["find", "--id", "Q2", "--json"])).stdout);
  assert.equal(qC2.base_commit, c1);
  assertOk(runCliSync(primary, ["promote", "Q2"]));
  assert.equal(fs.existsSync(path.join(primary, "good.js")), true);
  assert.equal(fs.existsSync(path.join(primary, "bad.js")), false);
  assert.equal(fs.existsSync(wtC), true);

  assertOk(runCliSync(primary, ["promote", "Q1"]));
  assert.equal(fs.existsSync(path.join(primary, "bad.js")), false);
  assert.equal(fs.existsSync(wtC), false);

  // 4. Primary stacked rebase conflict -> --continue -> remap Q2 & Q3 -> reset Q3 at HEAD -> promote Q2
  const dBase = git(primary, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(primary, "app.js"), "export const version = 3;\n", "utf8");
  git(primary, "add", "app.js");
  git(primary, "commit", "-q", "-m", "exp: stack Q1");
  assertOk(runCliSync(primary, ["queue", "--name", "Stack Q1", "--what", "v3", "--base-commit", dBase]));

  fs.writeFileSync(path.join(primary, "app.js"), "export const version = 4;\n", "utf8");
  git(primary, "add", "app.js");
  git(primary, "commit", "-q", "-m", "feat: stack Q2");
  assertOk(runCliSync(primary, ["queue", "--name", "Stack Q2", "--what", "v4"]));

  fs.writeFileSync(path.join(primary, "stack3.js"), "export const s3 = 3;\n", "utf8");
  git(primary, "add", "stack3.js");
  git(primary, "commit", "-q", "-m", "exp: stack Q3");
  assertOk(runCliSync(primary, ["queue", "--name", "Stack Q3", "--what", "s3"]));

  const rebConf = runCliSync(primary, ["promote", "Q1", "--dismiss"]);
  assert.equal(rebConf.status, 2);
  assert.match(rebConf.stderr, /rebase conflict while removing Q1/);

  fs.writeFileSync(path.join(primary, "app.js"), "export const version = 4; // clean\n", "utf8");
  git(primary, "add", "app.js");
  const contD = assertOk(runCliSync(primary, ["promote", "Q1", "--continue"]));
  assert.ok(contD.stdout.includes("remapped Q2, Q3"));

  const qD2 = JSON.parse(assertOk(runCliSync(primary, ["find", "--id", "Q2", "--json"])).stdout);
  assert.equal(qD2.base_commit, dBase);

  assertOk(runCliSync(primary, ["promote", "Q3", "--dismiss"]));
  assert.equal(git(primary, "rev-parse", "HEAD"), qD2.tip_commit);
  assert.equal(fs.existsSync(path.join(primary, "stack3.js")), false);
  assertOk(runCliSync(primary, ["promote", "Q2", "--observed", "Kept v4", "--verdict", "fixed"]));

  // 5. Merge-commit rejection at `sim queue`
  const wtE = path.join(root, "wt-e");
  git(primary, "worktree", "add", "-q", "-b", "feat/e", wtE);
  fs.writeFileSync(path.join(wtE, "branch.js"), "1\n", "utf8");
  git(wtE, "add", "branch.js");
  git(wtE, "commit", "-q", "-m", "branch work");

  fs.writeFileSync(path.join(primary, "main-work.js"), "2\n", "utf8");
  git(primary, "add", "main-work.js");
  git(primary, "commit", "-q", "-m", "main work");

  git(wtE, "merge", "--no-edit", "main");
  const badMerge = runCliSync(wtE, ["queue", "--name", "Merge branch", "--what", "Has merge commit"]);
  assert.equal(badMerge.status, 2);
  assert.match(badMerge.stderr, /contains merge commit\(s\)/);
  git(primary, "worktree", "remove", "--force", wtE);
  git(primary, "branch", "-D", "feat/e");

  // 6. Published-upstream guard refuses to rewrite commits already pushed to origin/main
  git(primary, "add", ".sim/ledger.json");
  git(primary, "commit", "-q", "-m", "chore: commit ledger");
  git(primary, "push", "-q", "origin", "main");

  assertOk(runCliSync(primary, ["queue", "--name", "Pushed commit", "--what", "Already on origin/main"]));
  const blockedPush = runCliSync(primary, ["promote", "Q1", "--dismiss"]);
  assert.equal(blockedPush.status, 2);
  assert.match(blockedPush.stderr, /already pushed to origin\/main/);
  assertOk(runCliSync(primary, ["promote", "Q1", "--dismiss", "--no-git"]));

  assert.equal(git(primary, "status", "--porcelain"), "");
  assert.equal(fs.existsSync(path.join(primary, ".sim", "queue.json")), false);
  const sum = assertOk(runCliSync(primary, ["summary", "--include-queue"])).stdout;
  for (const id of ["P1", "P2", "P3", "P4", "P5"]) {
    assert.ok(sum.includes(`**${id}**`), `missing ${id} in summary`);
  }
});
