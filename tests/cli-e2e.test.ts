import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { runCli } from "../src/cli.js";
import * as sync from "../src/sync.js";
import {
  assertOk,
  copyToyProject,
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

function proseOutsideBlock(project: string): string {
  const text = fs.readFileSync(path.join(project, "AGENTS.md"), "utf8");
  const start = text.indexOf(sync.START);
  const end = text.indexOf(sync.END) + sync.END.length;
  return text.slice(0, start) + text.slice(end);
}

function logArgs(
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
  const args = ["log"];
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

test("default push_max_chars: 0 keeps AGENTS.md byte-identical with zero mtime change across all writes and tool changes", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);

  // Default init writes push_max_chars: 0, summary_budget_chars: 16000, and syncs the static pointer block once.
  const initOut = assertOk(runCliSync(p, ["init"])).stdout;
  assert.ok(initOut.includes("Initialized sim-harness") && initOut.includes("sync: AGENTS.md (updated)"));
  const cfg = JSON.parse(fs.readFileSync(path.join(p, ".sim", "config.json"), "utf8"));
  assert.equal(cfg.push_max_chars, 0);
  assert.equal(cfg.summary_budget_chars, 16000);

  const agentsPath = path.join(p, "AGENTS.md");
  const initialBlk = blockOf(p);
  assert.ok(initialBlk.includes("**Pull the SIM briefing first**"));
  assert.equal(initialBlk.includes("more problem"), false);
  assert.equal(initialBlk.includes("more tool"), false);
  assert.equal(initialBlk.includes("### Evaluated Problems"), false);
  assert.equal(initialBlk.includes("### Registered Tools"), false);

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

  // 1. sim log (create + update)
  const l1 = assertOk(runCliSync(p, logArgs({ name: "Cache invalidation bug", i: 1 })));
  assertAgentsUntouched("sim log (create P1)", l1.stdout);
  const l2 = assertOk(runCliSync(p, logArgs({ pid: "P1", verdict: "partial", i: 2 })));
  assertAgentsUntouched("sim log (update P1)", l2.stdout);

  // 2. sim archive / sim unarchive
  const arch = assertOk(runCliSync(p, ["archive", "P1"]));
  assertAgentsUntouched("sim archive", arch.stdout);
  const unarch = assertOk(runCliSync(p, ["unarchive", "P1"]));
  assertAgentsUntouched("sim unarchive", unarch.stdout);

  // 3. sim merge
  assertOk(runCliSync(p, logArgs({ name: "Duplicate cache bug", i: 3 })));
  const merged = assertOk(runCliSync(p, ["merge", "P2", "P1"]));
  assertAgentsUntouched("sim merge", merged.stdout);

  // 4. sim import
  const batchPath = path.join(p, "batch.json");
  fs.writeFileSync(
    batchPath,
    JSON.stringify({
      problems: [
        {
          name: "Imported regression",
          attempts: [
            {
              what: "Added lock suspecting race",
              observed: "Still races",
              verdict: "falsified",
            },
          ],
        },
      ],
    }),
    "utf8",
  );
  const imp = assertOk(runCliSync(p, ["import", batchPath]));
  assertAgentsUntouched("sim import", imp.stdout);

  // 5. Adding a tool (undocumented, then documented) + sim check-tools
  makeTool(p, "diff-frames.sh", "#!/bin/sh\necho diff\n");
  const failTools = runCliSync(p, ["check-tools"]);
  assert.equal(failTools.status, 1);
  assertAgentsUntouched("adding undocumented tool + check-tools", failTools.stdout);

  makeSkill(p, "diff-frames", "Diff captured frames");
  const okTools = assertOk(runCliSync(p, ["check-tools"]));
  assertAgentsUntouched("documenting tool + check-tools", okTools.stdout);

  // 6. Explicit sim sync reports unchanged and leaves mtime untouched
  const synced = assertOk(runCliSync(p, ["sync"]));
  assert.equal(synced.stdout.trim(), "AGENTS.md: unchanged");
  assertAgentsUntouched("sim sync");

  // Meanwhile `sim summary` pulls the full up-to-date briefing & registered tools
  const summary = assertOk(runCliSync(p, ["summary"])).stdout;
  assert.ok(summary.includes("Cache invalidation bug"));
  assert.ok(summary.includes("Imported regression"));
  assert.ok(summary.includes("tools/diff-frames.sh"));
  assert.ok(summary.includes("Diff captured frames"));
});

test("default push_max_chars: 0 preserves bytes and mtime across CRLF AGENTS.md, :standalone rule, and symlinked peer", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);

  // Convert AGENTS.md to CRLF and create a symlinked peer CLAUDE.md -> AGENTS.md
  const agentsPath = path.join(p, "AGENTS.md");
  fs.writeFileSync(agentsPath, FIXTURE_PROSE.replace(/\r?\n/g, "\r\n"), "utf8");
  const claudePath = path.join(p, "CLAUDE.md");
  fs.symlinkSync("AGENTS.md", claudePath);
  const rulePath = path.join(p, ".agents", "rules", "sim-harness.md");

  assertOk(
    runCliSync(p, [
      "init",
      "--sync-target",
      "AGENTS.md:fenced",
      "--sync-target",
      "CLAUDE.md:fenced",
      "--sync-target",
      ".agents/rules/sim-harness.md:standalone",
    ]),
  );

  // Verify CRLF preserved in AGENTS.md and simulate CRLF checkout of standalone rule too
  const agentsText = fs.readFileSync(agentsPath, "utf8");
  assert.ok(agentsText.includes("\r\n") && !agentsText.replace(/\r\n/g, "").includes("\n"));
  fs.writeFileSync(rulePath, fs.readFileSync(rulePath, "utf8").replace(/\r?\n/g, "\r\n"), "utf8");

  const fixedTime = new Date(Date.now() - 60_000);
  fs.utimesSync(agentsPath, fixedTime, fixedTime);
  fs.utimesSync(rulePath, fixedTime, fixedTime);
  const agentsBefore = { bytes: fs.readFileSync(agentsPath), st: fs.statSync(agentsPath) };
  const ruleBefore = { bytes: fs.readFileSync(rulePath), st: fs.statSync(rulePath) };

  const assertAllUntouched = (step: string) => {
    assert.deepEqual(fs.readFileSync(agentsPath), agentsBefore.bytes, `AGENTS.md bytes changed after ${step}`);
    assert.equal(fs.statSync(agentsPath).mtimeMs, agentsBefore.st.mtimeMs, `AGENTS.md mtime changed after ${step}`);
    assert.equal(fs.statSync(agentsPath).ino, agentsBefore.st.ino, `AGENTS.md inode changed after ${step}`);
    assert.equal(fs.lstatSync(claudePath).isSymbolicLink(), true, `CLAUDE.md symlink broken after ${step}`);
    assert.deepEqual(fs.readFileSync(rulePath), ruleBefore.bytes, `standalone rule bytes changed after ${step}`);
    assert.equal(fs.statSync(rulePath).mtimeMs, ruleBefore.st.mtimeMs, `standalone rule mtime changed after ${step}`);
    assert.equal(fs.statSync(rulePath).ino, ruleBefore.st.ino, `standalone rule inode changed after ${step}`);
  };

  assertOk(runCliSync(p, logArgs({ name: "CRLF standalone invariance bug", i: 1 })));
  assertAllUntouched("sim log");

  const batchPath = path.join(p, "batch.json");
  fs.writeFileSync(
    batchPath,
    JSON.stringify({
      problems: [
        {
          name: "Imported standalone check",
          attempts: [{ what: "w", observed: "o", verdict: "fixed" }],
        },
      ],
    }),
    "utf8",
  );
  assertOk(runCliSync(p, ["import", batchPath]));
  assertAllUntouched("sim import");

  makeTool(p, "probe.sh", "#!/bin/sh\necho ok\n");
  makeSkill(p, "probe", "Probe helper");
  assertOk(runCliSync(p, ["check-tools"]));
  assertAllUntouched("tool addition + check-tools");

  const synced = assertOk(runCliSync(p, ["sync"])).stdout;
  assert.ok(synced.includes("AGENTS.md: unchanged"));
  assert.ok(synced.includes("CLAUDE.md: unchanged"));
  assert.ok(synced.includes(".agents/rules/sim-harness.md: unchanged"));
  assertAllUntouched("sim sync");
});

test("opt-in --push-max-chars 6000 --no-auto-sync keeps AGENTS.md untouched mid-session and updates on manual sim sync", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);

  assertOk(runCliSync(p, ["init", "--push-max-chars", "6000", "--no-auto-sync"]));
  const agentsPath = path.join(p, "AGENTS.md");
  assert.ok(blockOf(p).includes("(none yet"));

  const fixedTime = new Date(Date.now() - 60_000);
  fs.utimesSync(agentsPath, fixedTime, fixedTime);
  const initialBytes = fs.readFileSync(agentsPath);
  const initialStat = fs.statSync(agentsPath);

  assertOk(runCliSync(p, logArgs({ name: "Deferred sync problem", i: 1 })));
  makeTool(p, "snap-tool.sh", "#!/bin/sh\necho snap\n");
  makeSkill(p, "snap-tool", "Snapshot test tool");
  assertOk(runCliSync(p, ["check-tools"]));

  // Mid-session writes never touch AGENTS.md when --no-auto-sync is enabled
  assert.deepEqual(fs.readFileSync(agentsPath), initialBytes);
  assert.equal(fs.statSync(agentsPath).mtimeMs, initialStat.mtimeMs);
  assert.equal(fs.statSync(agentsPath).ino, initialStat.ino);

  // Between sessions, manual `sim sync` pushes the snapshot
  const sync1 = assertOk(runCliSync(p, ["sync"]));
  assert.equal(sync1.stdout.trim(), "AGENTS.md: updated");
  const blk = blockOf(p);
  assert.ok(blk.includes("Deferred sync problem"));
  assert.ok(blk.includes("tools/snap-tool.sh"));

  // Second manual `sim sync` is strictly unchanged with zero mtime change
  fs.utimesSync(agentsPath, fixedTime, fixedTime);
  const afterSyncStat = fs.statSync(agentsPath);
  const sync2 = assertOk(runCliSync(p, ["sync"]));
  assert.equal(sync2.stdout.trim(), "AGENTS.md: unchanged");
  assert.equal(fs.statSync(agentsPath).mtimeMs, afterSyncStat.mtimeMs);
});

test("full CLI E2E workflow (opt-in pushed snapshot): init -> log (--no-reverted) -> overflow -> tools -> archive/reopen -> sync", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);

  // init with opt-in pushed snapshot
  const initOut = assertOk(
    runCliSync(p, ["init", "--meta-fields", "reference", "--summary-budget-chars", "2500", "--push-max-chars", "6000"]),
  ).stdout;
  assert.ok(initOut.includes("Initialized sim-harness") && initOut.includes("sync: AGENTS.md (updated)"));
  assert.ok(fs.readFileSync(path.join(p, "AGENTS.md"), "utf8").startsWith(FIXTURE_PROSE));
  assert.ok(blockOf(p).includes("(none yet"));

  // log falsified attempt: reverted defaults to true without passing --reverted
  assertOk(
    runCliSync(
      p,
      logArgs({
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
          "--meta",
          "reference=refs/case_04.png",
          "--harness",
          "dsh",
          "--model",
          "deepseek-v4.1-flash-1017",
        ],
      }),
    ),
  );

  // falsified with --no-reverted keeps reverted: false
  const dup = assertOk(
    runCliSync(
      p,
      logArgs({
        name: "reflection pass output INVERTED and dark on case_04!",
        i: 2,
        what: "Added reflection draw counter for diagnostics",
        more: ["--no-reverted"],
      }),
    ),
  );
  assert.ok(dup.stdout.includes("Updated P1"));

  // Passing both --reverted and --no-reverted fails cleanly
  assert.equal(
    runCliSync(p, logArgs({ pid: "P1", i: 99, more: ["--reverted", "--no-reverted"] })).status,
    2,
  );
  // `sim rule-out` was removed
  assert.equal(runCliSync(p, ["rule-out", "P1", "Dead end"]).status, 2);

  let b = blockOf(p);
  assert.ok(
    b.includes(
      "- **P1** [vulkan, reflections | reference=refs/case_04.png | 2 falsified]: " +
        "Reflection pass output inverted and dark on case_04",
    ),
  );
  assert.ok(b.includes("A1 ✗ falsified (reverted): Flipped projection Y"));
  assert.ok(b.includes("A2 ✗ falsified: Added reflection draw counter"));
  assert.ok(b.includes("`captures/p1_a1_diff.png`"));
  assert.equal(proseOutsideBlock(p).trimEnd(), FIXTURE_PROSE.trimEnd());

  const show = assertOk(runCliSync(p, ["show", "p1"])).stdout;
  assert.ok(show.includes("#1 falsified (reverted)"));
  assert.ok(show.includes("#2 falsified —"));
  assert.ok(show.includes("predicted: Reflections match reference orientation"));
  assert.ok(show.includes("harness=dsh model=deepseek-v4.1-flash-1017"));
  assert.ok(show.includes("evidence: captures/p1_a1_diff.png"));

  // Overflow compression keeps a 1-line index for every non-archived problem
  for (let i = 2; i <= 25; i++) {
    assertOk(
      runCliSync(
        p,
        logArgs({
          name: `Distinct problem ${i}`,
          i,
          what: `Approach ${i} ` + "with plenty of supporting detail ".repeat(4),
        }),
      ),
    );
  }
  b = blockOf(p);
  const ids = Array.from(b.matchAll(/^- \*\*(P\d+)\*\*/gm), (m) => m[1]);
  assert.deepEqual(
    ids.sort((a, c) => Number(a.slice(1)) - Number(c.slice(1))),
    Array.from({ length: 25 }, (_, i) => `P${i + 1}`),
  );
  assert.ok(b.includes("### Other Tracked Problems"));
  const [expanded, index] = b.split("### Other Tracked Problems");
  assert.ok(expanded.includes("**P25**"));
  assert.ok(
    index.includes(
      "- **P1** [vulkan, reflections | reference=refs/case_04.png | 2 falsified]: " +
        "Reflection pass output inverted and dark on case_04 -> `sim show P1`",
    ),
  );

  // Focus expands P1
  const focused = assertOk(runCliSync(p, ["summary", "--focus", "P1"])).stdout;
  assert.ok(focused.split("### Other Tracked Problems")[0].includes("Flipped projection Y"));

  // Tool gate
  makeTool(p, "capture-frame.py", "#!/usr/bin/env python3\nprint('capture')\n");
  const failTools = runCliSync(p, ["check-tools"]);
  assert.equal(failTools.status, 1);
  assert.ok(failTools.stdout.includes("Undocumented tool(s) in tools/: capture-frame."));
  assert.ok(blockOf(p).includes("UNDOCUMENTED"));

  makeSkill(p, "capture-frame", "Capture frame & diff against reference");
  const okTools = assertOk(runCliSync(p, ["check-tools"]));
  assert.ok(okTools.stdout.includes("OK: all 1 tool(s)"));
  assert.ok(blockOf(p).includes("tools/capture-frame.py"));
  assert.equal(blockOf(p).includes("UNDOCUMENTED"), false);

  // Archive -> hidden from briefing, log fails without --reopen, succeeds with --reopen
  assert.equal(runCliSync(p, ["status", "P1", "archived"]).status, 2); // `sim status` removed!
  assertOk(runCliSync(p, ["archive", "P1"]));
  assert.equal(blockOf(p).includes("**P1**"), false);
  assert.equal(runCliSync(p, ["find", "reflection"]).status, 1);
  const found = assertOk(runCliSync(p, ["find", "reflection", "--include-archived"])).stdout;
  assert.ok(found.startsWith("P1 [archived | vulkan, reflections"));
  assert.ok(assertOk(runCliSync(p, ["show", "P1"])).stdout.startsWith("P1 [archived]"));

  const blocked = runCliSync(p, logArgs({ pid: "P1", verdict: "regressed", i: 99 }));
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /P1 is archived.*--reopen/);

  const reopened = assertOk(runCliSync(p, logArgs({ pid: "P1", verdict: "regressed", i: 99, more: ["--reopen"] })));
  assert.ok(reopened.stdout.includes("Updated P1 (reopened): attempt 3 regressed"));
  assert.ok(blockOf(p).includes("**P1**"));

  // Re-archive and explicitly unarchive
  assertOk(runCliSync(p, ["archive", "P1"]));
  assertOk(runCliSync(p, ["unarchive", "P1"]));
  assert.ok(blockOf(p).includes("**P1**"));

  // Prose survived and sync is idempotent
  assert.equal(proseOutsideBlock(p).trimEnd(), FIXTURE_PROSE.trimEnd());
  const before = fs.readFileSync(path.join(p, "AGENTS.md"));
  assert.equal(assertOk(runCliSync(p, ["sync"])).stdout.trim(), "AGENTS.md: unchanged");
  assert.deepEqual(fs.readFileSync(path.join(p, "AGENTS.md")), before);
});

test("merge, alias resolution, env provenance, repeatable list flags, and subdirectory discovery", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);
  assertOk(runCliSync(p, ["init"]));

  assertOk(
    runCliSync(
      null,
      logArgs({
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
          "--meta",
          "k1=v1",
          "--meta",
          "k2=v2",
        ],
      }),
      { cwd: path.join(p, "src"), env: { SIM_HARNESS: "dsh", SIM_MODEL: "m-9" } },
    ),
  );
  assertOk(runCliSync(p, logArgs({ name: "Crash in loader on start", i: 2 })));
  const merged = assertOk(runCliSync(p, ["merge", "P2", "P1"]));
  assert.ok(merged.stdout.includes("Merged P2 into P1 (2 attempts); alias P2 -> P1"));

  const viaAlias = assertOk(runCliSync(p, logArgs({ pid: "P2", verdict: "fixed", i: 3 })));
  assert.ok(viaAlias.stdout.includes("Updated P1 (via alias P2): attempt 3 fixed"));
  assert.ok(assertOk(runCliSync(p, ["show", "P2"])).stdout.startsWith("(P2 is an alias of P1)"));

  const ledger = JSON.parse(fs.readFileSync(path.join(p, ".sim", "ledger.json"), "utf8"));
  const a1 = ledger.problems[0].attempts[0];
  assert.deepEqual(a1.files, ["a.py", "b.py", "c.py"]);
  assert.deepEqual(a1.evidence, ["e1.png", "e2.png"]);
  assert.equal(a1.harness, "dsh");
  assert.equal(a1.model, "m-9");
  assert.deepEqual(ledger.problems[0].tags, ["t1", "t2", "t3"]);
  assert.deepEqual(ledger.problems[0].meta, { k1: "v1", k2: "v2" });
});

test("push_max_chars caps synced block while sim summary pulls everything, and oversized AGENTS.md warns", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);
  assertOk(runCliSync(p, ["init", "--push-max-chars", "1500"]));

  for (let i = 1; i <= 20; i++) {
    assertOk(
      runCliSync(p, logArgs({ name: `Capped problem ${i}`, i, what: `Approach ${i} ` + "detail ".repeat(20) })),
    );
  }
  let b = blockOf(p);
  assert.ok(b.length < 1500);
  assert.ok(b.includes("**Pull the SIM briefing first**"));
  assert.ok(b.includes("not pushed here to keep this file small — run `sim summary`"));

  const summary = assertOk(runCliSync(p, ["summary"])).stdout;
  const ids = Array.from(summary.matchAll(/^- \*\*(P\d+)\*\*/gm), (m) => m[1]);
  assert.equal(ids.length, 20);
  assert.equal(summary.includes("Pull the SIM briefing first"), false);

  // Oversized AGENTS.md warns on sync and snapshot-updating writes, while still succeeding
  const agents = path.join(p, "AGENTS.md");
  fs.appendFileSync(agents, "\n## Huge appendix\n\n" + "lorem ipsum ".repeat(2600), "utf8");
  const syncRes = assertOk(runCliSync(p, ["sync"]));
  assert.ok(syncRes.stderr.includes("warning: AGENTS.md is ") && syncRes.stderr.includes("> 24 KB"));
  const logRes = assertOk(runCliSync(p, logArgs({ name: "Still recorded", i: 21 })));
  assert.ok(logRes.stdout.includes("Created P21") && logRes.stderr.includes("warning: AGENTS.md is "));

  // push_max_chars = 0 -> 100% static pull pointer only (no dynamic counts)
  assertOk(runCliSync(p, ["init", "--push-max-chars", "0"]));
  b = blockOf(p);
  assert.ok(
    b.includes("**Pull the SIM briefing first**") &&
      !/- \*\*P\d+\*\*/.test(b) &&
      !b.includes("more problem") &&
      !b.includes("more tool"),
  );
  assert.equal(runCliSync(p, ["init", "--push-max-chars", "-5"]).status, 2);

  // Under push_max_chars: 0, sync still warns on oversized AGENTS.md, while log leaves AGENTS.md untouched
  const syncResStatic = assertOk(runCliSync(p, ["sync"]));
  assert.ok(syncResStatic.stdout.includes("AGENTS.md: unchanged"));
  assert.ok(syncResStatic.stderr.includes("warning: AGENTS.md is ") && syncResStatic.stderr.includes("> 24 KB"));
});

test("broken sync target does not fail a saved write, and reinit preserves ledger", (t) => {
  const p = makeTempDir();
  t.after(() => rmDir(p));
  copyToyProject(p);
  assertOk(
    runCliSync(p, ["init", "--push-max-chars", "6000", "--sync-target", "CLAUDE.md", "--sync-target", "AGENTS.md"]),
  );
  fs.writeFileSync(path.join(p, "CLAUDE.md"), "<!-- SIM:START -->\nhalf\n", "utf8");

  const r = assertOk(runCliSync(p, logArgs({ name: "Saved despite sync", i: 1 })));
  assert.ok(r.stdout.includes("Created P1") && r.stderr.includes("WAS saved") && r.stderr.includes("CLAUDE.md"));
  assert.ok(blockOf(p).includes("Saved despite sync"));
  assert.equal(runCliSync(p, ["sync"]).status, 2);

  // Reinit with --force keeps ledger
  fs.unlinkSync(path.join(p, "CLAUDE.md"));
  const reinit = assertOk(runCliSync(p, ["init", "--force"]));
  assert.ok(reinit.stdout.includes("kept existing"));
  assert.ok(fs.readFileSync(path.join(p, ".sim", "ledger.json"), "utf8").includes("Saved despite sync"));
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
  const d = await runInteractive(["", "", "", "", "", "", "", "", ""]);
  assert.equal(d.rc, 0, d.err);
  assert.ok(d.out.includes("Initialized sim-harness"));
  const defaultCfg = JSON.parse(fs.readFileSync(path.join(p, ".sim", "config.json"), "utf8"));
  assert.equal(defaultCfg.push_max_chars, 0);
  assert.equal(defaultCfg.summary_budget_chars, 16000);

  // Custom answers
  const c = await runInteractive([
    "reference, metric",
    "none",
    "custom/skills",
    "warn",
    "4200",
    "6000",
    "no",
    "local",
    "AGENTS.md:fenced,CLAUDE.md:fenced",
  ]);
  assert.equal(c.rc, 0, c.err);
  const cfg = JSON.parse(fs.readFileSync(path.join(p, ".sim", "config.json"), "utf8"));
  assert.deepEqual(cfg.meta_fields, ["reference", "metric"]);
  assert.equal(cfg.tools_dir, "");
  assert.equal(cfg.skills_dir, "custom/skills");
  assert.equal(cfg.tool_gate_mode, "warn");
  assert.equal(cfg.summary_budget_chars, 4200);
  assert.equal(cfg.push_max_chars, 6000);
  assert.equal(cfg.auto_sync_on_write, false);
  assert.equal(cfg.vcs_mode, "local");
  assert.deepEqual(cfg.sync_targets, [
    { path: "AGENTS.md", mode: "fenced" },
    { path: "CLAUDE.md", mode: "fenced" },
  ]);
});
