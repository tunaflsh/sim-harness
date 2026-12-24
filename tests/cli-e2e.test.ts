import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { runCli } from "../src/cli.js";
import { loadConfig } from "../src/config.js";
import { executeSimTool, SIM_TOOL_DEFINITIONS } from "../src/mcp.js";
import { readUsageEvents } from "../src/usage/store.js";
import { blockOf, FIXTURE_PROSE, proseOutsideBlock, queueArgs, recordAttempt, summaryOf } from "./cli-helpers.js";
import {
  assertOk,
  copyToyProject,
  makeSkill,
  makeTempDir,
  makeTool,
  rmDir,
  runCliSync,
} from "./helpers.js";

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
  assert.ok(initialBlk.includes("1. Call `summary` at task start and after compaction"));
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

  // 1. sim record stage + promote (create + update)
  const q1 = assertOk(runCliSync(p, queueArgs({ name: "Cache invalidation bug", i: 1 })));
  assertAgentsUntouched("sim record stage (create P1)", q1.stdout);
  const p1 = assertOk(runCliSync(p, ["record", "Q1", "--promote"]));
  assertAgentsUntouched("sim record promote (create P1)", p1.stdout);
  const q2 = assertOk(runCliSync(p, queueArgs({ pid: "P1", verdict: "partial", i: 2 })));
  assertAgentsUntouched("sim record stage (update P1)", q2.stdout);
  const p2 = assertOk(runCliSync(p, ["record", "Q1", "--promote"]));
  assertAgentsUntouched("sim record promote (update P1)", p2.stdout);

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
  assert.ok(okTools.stdout.includes("OK: 1 tool documented in tools/."));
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

test("full CLI E2E workflow: init -> queue/promote (--no-reverted) -> overflow -> tools -> archive/unarchive -> re-init", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);

  const initOut = assertOk(
    runCliSync(p, ["init", "--summary-budget-chars", "2500"]),
  ).stdout;
  assert.ok(initOut.includes("Initialized sim-harness") && initOut.includes("sync: AGENTS.md (updated)"));
  const agentsAfterInit = fs.readFileSync(path.join(p, "AGENTS.md"), "utf8");
  assert.ok(agentsAfterInit.startsWith("<!-- SIM:START -->"));
  assert.ok(agentsAfterInit.endsWith(FIXTURE_PROSE));
  assert.ok(blockOf(p).includes("1. Call `summary` at task start and after compaction"));
  assert.ok(summaryOf(p).includes("None yet."));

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
      "- **P1** [2 falsified]: " +
        "Reflection pass output inverted and dark on case_04",
    ),
  );
  assert.ok(s.includes("A1 ✗ falsified (reverted): Flipped projection Y"));
  assert.ok(s.includes("A2 ✗ falsified: Added reflection draw counter"));
  assert.ok(s.includes("`captures/p1_a1_diff.png`"));
  assert.equal(proseOutsideBlock(p).trim(), FIXTURE_PROSE.trim());

  const show = assertOk(runCliSync(p, ["find", "--id", "p1"])).stdout;
  assert.ok(show.includes("#1 falsified (reverted)"));
  assert.ok(show.includes("#2 falsified —"));
  assert.ok(show.includes("predicted: Reflections match reference orientation"));
  assert.ok(show.includes("files: src/app.py"));
  assert.ok(show.includes("evidence: captures/p1_a1_diff.png"));

  // Combining --id with search filters fails cleanly, and removed --tag/--tags flags are rejected
  assert.equal(runCliSync(p, ["find", "--id", "P1", "reflection"]).status, 2);
  assert.equal(runCliSync(p, ["find", "--id", "P1", "--query", "reflection"]).status, 2);
  assert.equal(runCliSync(p, ["find", "--id", "P1", "--verdict", "falsified"]).status, 2);
  assert.match(runCliSync(p, ["summary", "--tag", "vulkan"]).stderr, /unknown option/);
  assert.match(runCliSync(p, ["find", "--tag", "vulkan"]).stderr, /unknown option/);
  assert.match(runCliSync(p, ["record", "--name", "x", "--what", "w", "--tags", "t"]).stderr, /unknown option/);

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
  assert.ok(s.includes("### Problem Index"));
  assert.equal(s.includes("### Recorded Problems\n"), false);
  assert.equal(s.includes("  - A1 "), false);
  assert.ok(s.includes("over the 2500-char budget"));
  assert.ok(
    s.includes(
      "- **P1** [2 falsified]: " +
        "Reflection pass output inverted and dark on case_04 -> `sim find --id P1`",
    ),
  );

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
  assert.ok(okTools.stdout.includes("OK: 1 tool documented in tools/."));
  const summaryWithTool = summaryOf(p);
  assert.equal(summaryWithTool.includes("tools/capture-frame.py"), false);
  assert.equal(summaryWithTool.includes("UNDOCUMENTED"), false);

  // Archive -> hidden from briefing, promote fails until explicitly unarchived
  assertOk(runCliSync(p, ["archive", "P1"]));
  assert.equal(summaryOf(p).includes("**P1**"), false);
  assert.equal(runCliSync(p, ["find", "reflection"]).status, 1);
  const found = assertOk(runCliSync(p, ["find", "reflection", "--include-archived"])).stdout;
  assert.ok(found.startsWith("P1 [archived | 2 falsified]:"));
  assert.ok(assertOk(runCliSync(p, ["find", "--id", "P1"])).stdout.startsWith("P1 [archived]"));

  assertOk(runCliSync(p, queueArgs({ pid: "P1", verdict: "regressed", i: 99 })));
  const blocked = runCliSync(p, ["record", "Q1", "--promote"]);
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /P1 is archived.*unarchive/);

  assertOk(runCliSync(p, ["archive", "P1", "--unarchive"]));
  const unarchivedPromo = assertOk(runCliSync(p, ["record", "Q1", "--promote"]));
  assert.ok(unarchivedPromo.stdout.includes("Promoted Q1 -> Updated P1: attempt 3 regressed"));
  assert.ok(summaryOf(p).includes("**P1**"));

  // Prose survived and re-init sync is idempotent
  assert.equal(proseOutsideBlock(p).trim(), FIXTURE_PROSE.trim());
  const before = fs.readFileSync(path.join(p, "AGENTS.md"));
  assert.ok(assertOk(runCliSync(p, ["init"])).stdout.includes("sync: AGENTS.md (unchanged)"));
  assert.deepEqual(fs.readFileSync(path.join(p, "AGENTS.md")), before);
});

test("consolidate, lineage pointers, repeatable list flags, and subdirectory discovery", (t) => {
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
      ],
    },
    { cwd: path.join(p, "src") },
  );
  recordAttempt(p, { name: "Crash in loader on start", i: 2 });
  const consolidated = assertOk(
    runCliSync(p, ["consolidate", "P1", "P2", "--name", "Startup loader race"]),
  );
  assert.ok(consolidated.stdout.includes("Consolidated P1, P2 -> P3 (2 attempts); archived P1, P2"));

  // Promoting against archived source P2 fails with pointer to P3; promoting against P3 succeeds
  assertOk(runCliSync(p, queueArgs({ pid: "P2", verdict: "fixed", i: 3 })));
  const blockedP2 = runCliSync(p, ["record", "Q1", "--promote"]);
  assert.equal(blockedP2.status, 2);
  assert.match(blockedP2.stderr, /P2 is archived \(superseded by P3\)/);
  assertOk(runCliSync(p, ["record", "Q1", "--dismiss"]));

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
  assert.equal("harness" in a1, false);
  assert.equal("model" in a1, false);
  assert.equal("tags" in p3, false);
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
  assert.ok(b.includes("1. Call `summary` at task start and after compaction") && !/- \*\*P\d+\*\*/.test(b));

  const summary = summaryOf(p);
  const ids = Array.from(summary.matchAll(/^- \*\*(P\d+)\*\*/gm), (m) => m[1]);
  assert.equal(ids.length, 20);
  assert.equal(summary.includes("Call `summary` at task start"), false);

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

  const agentsPath = path.join(p, "AGENTS.md");
  const fixedTime = new Date(Date.now() - 60_000);
  fs.utimesSync(agentsPath, fixedTime, fixedTime);
  const agentsBeforeRules = fs.readFileSync(agentsPath);
  const agentsStatBefore = fs.statSync(agentsPath);
  // Re-running `sim init` rewrites config.json without extra unknown keys and supports --tools-ignore, --queue-rule, --tool-rule, and --tools-dir without touching AGENTS.md
  const ruleInit = assertOk(
    runCliSync(p, [
      "init",
      "--tools-dir",
      "scripts",
      "--tools-ignore",
      "common_*",
      "--tools-ignore",
      "*.tmp",
      "--queue-rule",
      "Record failed tests and root causes via `record` (`sim record`).",
      "--tool-rule",
      "Use in-process `/rtx` commands and draft skills in `.sim/skill-drafts/<name>.md`.",
    ]),
  );
  assert.ok(ruleInit.stdout.includes("sync: AGENTS.md (unchanged)"));
  assert.deepEqual(fs.readFileSync(agentsPath), agentsBeforeRules);
  assert.equal(fs.statSync(agentsPath).mtimeMs, agentsStatBefore.mtimeMs);
  assert.equal(fs.statSync(agentsPath).ino, agentsStatBefore.ino);
  const rewritten = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
  assert.equal("extra_unknown_key" in rewritten, false);
  assert.deepEqual(rewritten.tools_ignore, ["common_*", "*.tmp"]);
  assert.equal(rewritten.queue_rule, "Record failed tests and root causes via `record` (`sim record`).");
  assert.equal(
    rewritten.tool_rule,
    "Use in-process `/rtx` commands and draft skills in `.sim/skill-drafts/<name>.md`.",
  );
  const sumCustom = summaryOf(p);
  assert.ok(sumCustom.includes("- Recording policy: Record failed tests and root causes via `record` (`sim record`)."));
  assert.ok(
    sumCustom.includes(
      "- Tooling policy: Use in-process `/rtx` commands and draft skills in `.sim/skill-drafts/<name>.md`.",
    ),
  );

  // Re-running `sim init` without --tool-rule preserves tool_rule; passing --tool-rule '' resets and omits it from config.json
  assertOk(runCliSync(p, ["init", "--summary-budget-chars", "12000"]));
  const kept = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
  assert.equal(
    kept.tool_rule,
    "Use in-process `/rtx` commands and draft skills in `.sim/skill-drafts/<name>.md`.",
  );
  assertOk(runCliSync(p, ["init", "--tool-rule", ""]));
  const reset = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
  assert.equal("tool_rule" in reset, false);
  assert.ok(summaryOf(p).includes("in-process commands, live client APIs, helper mods, or scripts"));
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

  // Documenting the script and re-enabling tools_dir emits no tool warning
  makeSkill(p, "legacy-check", "Run legacy check");
  const docInit = assertOk(runCliSync(p, ["init", "--tools-dir", "tools"]));
  assert.equal(docInit.stderr, "");
});

test("CLI maintains 1:1 parity with every MCP tool name and parameter (including --cwd, --snake_case, and =true/=false)", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);

  // 1. Live end-to-end invocations using exact MCP tool names and snake_case flags
  assertOk(
    runCliSync(null, [
      "init",
      "--cwd",
      p,
      "--sync_targets",
      "AGENTS.md",
      "--tools_ignore",
      "*.tmp",
      "--summary_budget_chars",
      "12000",
    ]),
  );
  assertOk(
    runCliSync(null, [
      "record",
      "--cwd",
      p,
      "--name",
      "Parity problem one",
      "--what",
      "Tested parity flag",
      "--observed",
      "Worked on first try",
      "--verdict",
      "falsified",
      "--reverted=false",
      "--promote=true",
    ]),
  );
  assertOk(
    runCliSync(null, [
      "record",
      "--cwd",
      p,
      "--name",
      "Parity problem two",
      "--what",
      "Tested second entry",
      "--observed",
      "Fixed cleanly",
      "--verdict",
      "fixed",
      "--promote=true",
    ]),
  );

  const sumRes = assertOk(runCliSync(null, ["--cwd", p, "summary", "--include_queue=true"]));
  assert.ok(sumRes.stdout.includes("Parity problem one"));
  assert.ok(sumRes.stdout.includes("A1 ✗ falsified: Tested parity flag"));

  // --cwd walks up from subdirectories just like MCP cwd
  const subSumRes = assertOk(runCliSync(null, ["summary", "--cwd", path.join(p, "src")]));
  assert.ok(subSumRes.stdout.includes("Parity problem one"));

  const findRes = assertOk(
    runCliSync(null, ["find", "--cwd", p, "--query", "parity", "--verdicts", "falsified", "--include_archived=false"]),
  );
  assert.ok(findRes.stdout.includes("P1 [1 falsified]: Parity problem one"));
  assert.equal(findRes.stdout.includes("P2"), false);

  assertOk(runCliSync(null, ["check_tools", "--cwd", p]));
  assertOk(runCliSync(null, ["archive", "--cwd", p, "--id", "P1", "--archived=true"]));
  assert.equal(summaryOf(p).includes("**P1**"), false);
  assertOk(runCliSync(null, ["archive", "--cwd", p, "--id", "P1", "--archived=false"]));
  assert.ok(summaryOf(p).includes("**P1**"));

  const consRes = assertOk(
    runCliSync(null, ["consolidate", "--cwd", p, "--sources", "P1", "P2", "--name", "Unified parity issue"]),
  );
  assert.ok(consRes.stdout.includes("Consolidated P1, P2 -> P3"));

  // 2. Exhaustive reflection check over SIM_TOOL_DEFINITIONS: every MCP tool name & property must be accepted by CLI parser
  for (const def of SIM_TOOL_DEFINITIONS) {
    const props = def.inputSchema.properties as Record<string, { type: string }>;
    for (const [propName, schema] of Object.entries(props)) {
      const cliArgs: string[] = [def.name, "--cwd", p];
      if (propName !== "cwd") {
        if (schema.type === "boolean") {
          cliArgs.push(`--${propName}=false`);
        } else if (schema.type === "integer") {
          cliArgs.push(`--${propName}`, "2");
        } else if (def.name === "select" && propName === "falsified") {
          cliArgs.push(`--${propName}`, "Q1:reason");
        } else {
          cliArgs.push(`--${propName}`, "testval");
        }
      }
      const res = runCliSync(null, cliArgs);
      assert.equal(
        /unknown command|unknown option/i.test(res.stderr),
        false,
        `CLI rejected MCP tool/param '${def.name} --${propName}': ${res.stderr}`,
      );
    }
  }
});

test("CLI sim record emits non-blocking hygiene warnings on stderr for bad inputs and stays silent on clean inputs", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);
  assertOk(runCliSync(p, ["init"]));

  // `sim record -h` includes concise hygiene guidance
  const helpRes = assertOk(runCliSync(p, ["record", "-h"]));
  assert.ok(helpRes.stdout.includes("one specific root cause per P#"));
  assert.ok(helpRes.stdout.includes("--verdict falsified"));

  // Clean 1-step records emit zero warnings on stderr up through 8 attempts
  for (let i = 0; i < 8; i++) {
    const res = assertOk(
      runCliSync(p, [
        "record",
        ...(i === 0 ? ["--name", "Socket timeout on idle reconnect"] : ["--id", "P1"]),
        "--what",
        `Tuned keepalive interval iteration ${i}`,
        "--observed",
        `Reconnect probe ${i} completed`,
        "--verdict",
        i === 7 ? "fixed" : "partial",
        "--promote",
      ]),
    );
    assert.equal(res.stderr, "", `clean attempt ${i + 1} should produce empty stderr`);
  }

  // Staging against P1 (8 existing attempts) with wave prefix & buried-falsified text succeeds (exit 0) and warns on stderr
  const stageWarn = assertOk(
    runCliSync(p, [
      "record",
      "--id",
      "P1",
      "--what",
      "Phase 4: first tried retry loop, then reset socket",
      "--observed",
      "Retry loop did not fix timeout; reset fixed it",
      "--verdict",
      "fixed",
    ]),
  );
  assert.ok(stageWarn.stdout.includes("Queued Q1"));
  assert.match(stageWarn.stderr, /sim: warning: P1 already has 8 attempts/);
  assert.match(stageWarn.stderr, /sim: warning: 'what' starts with a wave\/milestone changelog prefix/);
  assert.match(stageWarn.stderr, /sim: warning: 'fixed' attempt mentions a reverted or failed earlier try/);

  // Promoting Q1 also succeeds (exit 0) and emits all 3 warnings on stderr
  const promoteWarn = assertOk(runCliSync(p, ["record", "Q1", "--promote"]));
  assert.ok(promoteWarn.stdout.includes("Promoted Q1 -> Updated P1: attempt 9 fixed"));
  assert.match(promoteWarn.stderr, /sim: warning: P1 already has 8 attempts/);
  assert.match(promoteWarn.stderr, /sim: warning: 'what' starts with a wave\/milestone changelog prefix/);
  assert.match(promoteWarn.stderr, /sim: warning: 'fixed' attempt mentions a reverted or failed earlier try/);
});

test("multi-workspace summary (extra_cwds) prints shared rules once across CLI and MCP, deduplicates roots, and logs usage per repo", async (t) => {
  const repoA = makeTempDir("sim-multi-a-");
  const repoB = makeTempDir("sim-multi-b-");
  t.after(() => {
    rmDir(repoA);
    rmDir(repoB);
  });
  copyToyProject(repoA);
  copyToyProject(repoB);

  assertOk(
    runCliSync(repoA, [
      "init",
      "--queue-rule",
      "Repo A Java mod recording policy.",
      "--tool-rule",
      "Repo A live client tooling policy.",
    ]),
  );
  assertOk(
    runCliSync(repoB, [
      "init",
      "--queue-rule",
      "Repo B Vulkan runtime recording policy.",
      "--tool-rule",
      "Repo B C++ shader tooling policy.",
    ]),
  );

  recordAttempt(repoA, { name: "Repo A shader hook mismatch", i: 1 });
  recordAttempt(repoB, { name: "Repo B Vulkan barrier hazard", i: 2 });

  // CLI multi-workspace summary prints shared rules once, both workspace headings/policies/problems, and deduplicates repeated dirs
  const cliMulti = assertOk(
    runCliSync(null, ["summary", "--cwd", repoA, "--extra-cwds", repoA, repoB]),
  ).stdout;
  assert.equal(cliMulti.split("How to use these entries:").length - 1, 1);
  assert.ok(cliMulti.includes(`## Workspace: ${path.basename(repoA)}`));
  assert.ok(cliMulti.includes(`## Workspace: ${path.basename(repoB)}`));
  assert.ok(cliMulti.includes("- Recording policy: Repo A Java mod recording policy."));
  assert.ok(cliMulti.includes("- Tooling policy: Repo A live client tooling policy."));
  assert.ok(cliMulti.includes("- Recording policy: Repo B Vulkan runtime recording policy."));
  assert.ok(cliMulti.includes("- Tooling policy: Repo B C++ shader tooling policy."));
  assert.ok(cliMulti.includes("Repo A shader hook mismatch"));
  assert.ok(cliMulti.includes("Repo B Vulkan barrier hazard"));

  // MCP multi-workspace summary produces the same single-rules multi-workspace output and records usage in both repos
  const mcpMulti = await executeSimTool("summary", { cwd: repoA, extra_cwds: [repoB, path.join(repoA, "src")] });
  assert.equal(Boolean(mcpMulti.isError), false, mcpMulti.text);
  assert.equal(mcpMulti.text.split("How to use these entries:").length - 1, 1);
  assert.ok(mcpMulti.text.includes("Repo A shader hook mismatch"));
  assert.ok(mcpMulti.text.includes("Repo B Vulkan barrier hazard"));

  const usageA = readUsageEvents(repoA).events.filter((e) => e.tool === "summary");
  const usageB = readUsageEvents(repoB).events.filter((e) => e.tool === "summary");
  assert.equal(usageA.length, 2);
  assert.equal(usageB.length, 2);
  assert.deepEqual(usageB.map((e) => e.channel), ["cli", "mcp"]);

  // Symlinked duplicate workspace dedup + singular --extra-cwd alias + blank entry ignored
  const linkA = path.join(path.dirname(repoA), `${path.basename(repoA)}-link`);
  fs.symlinkSync(repoA, linkA);
  t.after(() => fs.rmSync(linkA, { force: true }));
  const dedupSymlink = assertOk(
    runCliSync(null, ["summary", "--cwd", repoA, "--extra-cwd", linkA, "--extra-cwd", ""]),
  ).stdout;
  assert.equal(dedupSymlink.includes("## Workspace:"), false, "symlinked duplicate should collapse to single-repo mode");

  // Pending Q# entries hidden by default across both workspaces and shown with include_queue: true
  assertOk(runCliSync(repoB, ["record", "--name", "Repo B pending item", "--what", "Staged worker try"]));
  const hideQ = await executeSimTool("summary", { cwd: repoA, extra_cwds: [repoB] });
  assert.equal(Boolean(hideQ.isError), false, hideQ.text);
  assert.equal(hideQ.text.includes("Repo B pending item"), false);
  const showQ = await executeSimTool("summary", { cwd: repoA, extra_cwds: [repoB], include_queue: true });
  assert.equal(Boolean(showQ.isError), false, showQ.text);
  assert.ok(showQ.text.includes("### Pending Queue"));
  assert.ok(showQ.text.includes("Repo B pending item"));

  // Per-workspace budget overflow: repoA expanded, repoB overflows to 1-line index; per-repo usage records exact mode
  assertOk(runCliSync(repoB, ["init", "--summary-budget-chars", "10"]));
  const mixedBudget = await executeSimTool("summary", { cwd: repoA, extra_cwds: [repoB] });
  assert.equal(Boolean(mixedBudget.isError), false, mixedBudget.text);
  assert.ok(mixedBudget.text.includes("### Recorded Problems"));
  assert.ok(mixedBudget.text.includes("### Problem Index"));
  const lastUsageA = readUsageEvents(repoA).events.filter((e) => e.tool === "summary").at(-1);
  const lastUsageB = readUsageEvents(repoB).events.filter((e) => e.tool === "summary").at(-1);
  assert.equal(lastUsageA?.mode, "expanded");
  assert.equal(lastUsageB?.mode, "index");

  // Uninitialized and version-mismatched extra_cwds name the failing workspace and do not log ok=false into primary
  const primaryCountBeforeErr = readUsageEvents(repoA).events.length;
  const uninitDir = makeTempDir("sim-multi-uninit-");
  t.after(() => rmDir(uninitDir));
  const errUninit = await executeSimTool("summary", { cwd: repoA, extra_cwds: [uninitDir] });
  assert.equal(errUninit.isError, true);
  assert.ok(errUninit.text.includes(uninitDir));

  const cfgBPath = path.join(repoB, ".sim", "config.json");
  const origCfgB = fs.readFileSync(cfgBPath, "utf8");
  fs.writeFileSync(cfgBPath, JSON.stringify({ ...JSON.parse(origCfgB), harness_version: "2.0.0" }, null, 2) + "\n");
  const errOld = await executeSimTool("summary", { cwd: repoA, extra_cwds: [repoB] });
  assert.equal(errOld.isError, true);
  assert.ok(errOld.text.includes(repoB), `expected failing workspace path in error: ${errOld.text}`);

  fs.writeFileSync(cfgBPath, JSON.stringify({ ...JSON.parse(origCfgB), harness_version: "99.0.0" }, null, 2) + "\n");
  const errNew = await executeSimTool("summary", { cwd: repoA, extra_cwds: [repoB] });
  assert.equal(errNew.isError, true);
  assert.ok(errNew.text.includes(repoB), `expected failing workspace path in error: ${errNew.text}`);
  fs.writeFileSync(cfgBPath, origCfgB, "utf8");

  assert.equal(
    readUsageEvents(repoA).events.length,
    primaryCountBeforeErr,
    "failing extra_cwds must not log ok=false against healthy primary workspace",
  );
});
