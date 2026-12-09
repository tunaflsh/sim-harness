import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { executeSimTool } from "../src/mcp.js";
import type { ProposalBatchStatus } from "../src/git/propose.js";
import { proposalsPath, type ProposalBatch } from "../src/proposals.js";
import {
  assertOk,
  copyToyProject,
  gitAvailable,
  makeTempDir,
  rmDir,
  runCliSync,
} from "./helpers.js";

function git(cwd: string, args: string[]): string {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed in ${cwd}:\n${res.stdout}\n${res.stderr}`);
  return res.stdout.trim();
}

function setupInitializedGitRepo(): string {
  const dir = makeTempDir("sim-propose-repo-");
  copyToyProject(dir, true);
  assertOk(runCliSync(dir, ["init", "--tools-dir", ""]));
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "--no-gpg-sign", "-m", "chore: initial repo with SIM"]);
  return dir;
}

test("propose prepare enforces guardrails (required goal, anti-recursion, dirty tree, count bounds, base_dir outside repo) via CLI & MCP", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const repo = setupInitializedGitRepo();
  const baseDir = makeTempDir("sim-propose-slots-");
  t.after(() => {
    rmDir(baseDir);
    rmDir(repo);
  });

  // 1. Missing goal rejected via MCP and CLI
  const noGoalMcp = await executeSimTool("propose", { cwd: repo });
  assert.equal(noGoalMcp.isError, true);
  assert.match(noGoalMcp.text, /'goal' is required/);

  const noGoalCli = runCliSync(repo, ["propose", "prepare"]);
  assert.equal(noGoalCli.status, 2);
  assert.match(noGoalCli.stderr, /--goal is required/);

  // 2. Invalid count rejected via MCP and CLI
  const badCountMcp = await executeSimTool("propose", { cwd: repo, goal: "Fix cache", count: 1 });
  assert.equal(badCountMcp.isError, true);
  assert.match(badCountMcp.text, /between 2 and 5/);

  const badCountCli = runCliSync(repo, ["propose", "prepare", "--goal", "Fix cache", "--count", "6"]);
  assert.equal(badCountCli.status, 2);
  assert.match(badCountCli.stderr, /between 2 and 5/);

  // 3. base_dir inside the Git repo is rejected
  const insideBase = await executeSimTool("propose", {
    cwd: repo,
    goal: "Fix cache",
    base_dir: path.join(repo, "nested-wt"),
  });
  assert.equal(insideBase.isError, true);
  assert.match(insideBase.text, /must be outside the Git repository/);

  // 4. Dirty tracked primary worktree is rejected
  const appFile = path.join(repo, "src", "app.py");
  const originalApp = fs.readFileSync(appFile, "utf8");
  fs.writeFileSync(appFile, originalApp + "# dirty\n", "utf8");
  const dirtyRes = await executeSimTool("propose", { cwd: repo, goal: "Fix cache", base_dir: baseDir });
  assert.equal(dirtyRes.isError, true);
  assert.match(dirtyRes.text, /uncommitted tracked changes/);
  fs.writeFileSync(appFile, originalApp, "utf8");

  // 5. Clean prepare succeeds via CLI and keeps primary git status clean
  const prepCli = assertOk(
    runCliSync(repo, [
      "propose",
      "prepare",
      "--goal",
      "Fix cache eviction with zero deps",
      "--count",
      "2",
      "--base-dir",
      baseDir,
      "--eval-cmd",
      "python3 -m unittest",
      "--baseline",
      "2/2 cache tests fail on HEAD",
      "--setup-cmd",
      "echo setup",
    ]),
  );
  assert.ok(prepCli.stdout.includes("## Proposal Dispatch Plan (B1)"));
  assert.ok(prepCli.stdout.includes("- goal: Fix cache eviction with zero deps"));
  assert.ok(prepCli.stdout.includes("- eval_cmd: python3 -m unittest"));
  assert.ok(prepCli.stdout.includes("- baseline: 2/2 cache tests fail on HEAD"));
  assert.ok(prepCli.stdout.includes("- setup_cmd: echo setup"));
  assert.ok(prepCli.stdout.includes("sim/propose-b1-1"));
  assert.ok(prepCli.stdout.includes("sim/propose-b1-2"));
  assert.ok(prepCli.stdout.includes("never symlink `node_modules`"));
  assert.ok(fs.existsSync(proposalsPath(repo)));

  // .sim/proposals.json must not dirty git status
  assert.equal(git(repo, ["status", "--porcelain"]), "");

  const store = JSON.parse(fs.readFileSync(proposalsPath(repo), "utf8")) as { batches: ProposalBatch[] };
  assert.equal(store.batches.length, 1);
  const slot1 = store.batches[0].slots[0];
  assert.ok(fs.existsSync(slot1.worktree));

  // 6. Anti-recursion guard: calling propose or select from inside a linked worktree is rejected
  const nestedMcp = await executeSimTool("propose", { cwd: slot1.worktree, goal: "Nested" });
  assert.equal(nestedMcp.isError, true);
  assert.match(nestedMcp.text, /linked Git worktree/);

  const nestedCli = runCliSync(slot1.worktree, ["propose", "--goal", "Nested"]);
  assert.equal(nestedCli.status, 2);
  assert.match(nestedCli.stderr, /linked Git worktree/);

  const nestedSelect = await executeSimTool("select", { cwd: slot1.worktree, dismiss_all: true });
  assert.equal(nestedSelect.isError, true);
  assert.match(nestedSelect.text, /linked Git worktree/);

  // Status-only batch_id rejected without status=true; extra params ignored when status=true
  const badBatchId = await executeSimTool("propose", { cwd: repo, goal: "Bad", batch_id: "B1" });
  assert.equal(badBatchId.isError, true);
  assert.match(badBatchId.text, /status-only/);

  const ignoredParamsStatus = await executeSimTool("propose", {
    cwd: repo,
    status: true,
    batch_id: "B1",
    goal: "ignored",
    count: 5,
  });
  assert.equal(Boolean(ignoredParamsStatus.isError), false, ignoredParamsStatus.text);
  assert.ok(ignoredParamsStatus.text.includes("## Proposal Batch B1"));

  // 7. select --dismiss-all cleanly removes all unqueued/crashed slots and deletes .sim/proposals.json
  const dismissAllRes = assertOk(runCliSync(repo, ["select", "--batch", "B1", "--dismiss-all"]));
  assert.ok(dismissAllRes.stdout.includes("Dismissed all candidates in B1"));
  assert.equal(fs.existsSync(slot1.worktree), false);
  assert.equal(fs.existsSync(proposalsPath(repo)), false);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
});

test("propose status joins Q# metadata, diff_stat, and detects dirty trees, merge commits, and symlinked node_modules", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const repo = setupInitializedGitRepo();
  const baseDir = makeTempDir("sim-propose-status-");
  const fakeNodeModules = makeTempDir("sim-fake-nm-");
  t.after(() => {
    rmDir(baseDir);
    rmDir(fakeNodeModules);
    rmDir(repo);
  });

  const prep = await executeSimTool("propose", {
    cwd: repo,
    goal: "Fix cache eviction with O(1) get/set",
    count: 3,
    base_dir: baseDir,
    eval_cmd: "npm test",
    baseline: "eviction test fails on HEAD",
    json: true,
  });
  assert.equal(Boolean(prep.isError), false, prep.text);
  const { batch } = JSON.parse(prep.text) as { batch: ProposalBatch };
  assert.equal(batch.id, "B1");
  assert.equal(batch.slots.length, 3);

  const [s1, s2, s3] = batch.slots;

  // Slot 1: clean linear commit + queued (ready!)
  fs.writeFileSync(path.join(s1.worktree, "src", "app.py"), "print('option 1')\n", "utf8");
  git(s1.worktree, ["add", "src/app.py"]);
  git(s1.worktree, ["commit", "--no-gpg-sign", "-m", "feat: option 1"]);
  const q1 = await executeSimTool("queue", {
    cwd: s1.worktree,
    name: "Cache eviction strategy",
    what: "Implemented option 1 in src/app.py",
    predicted: "Passes all eviction tests",
    files: ["src/app.py"],
  });
  assert.equal(Boolean(q1.isError), false, q1.text);
  assert.ok(q1.text.includes("Queued Q1"));

  // Slot 2: commit + dirty untracked file + symlinked node_modules (not queued)
  fs.writeFileSync(path.join(s2.worktree, "src", "app.py"), "print('option 2')\n", "utf8");
  git(s2.worktree, ["add", "src/app.py"]);
  git(s2.worktree, ["commit", "--no-gpg-sign", "-m", "feat: option 2"]);
  fs.writeFileSync(path.join(s2.worktree, "scratch.tmp"), "untracked\n", "utf8");
  fs.symlinkSync(fakeNodeModules, path.join(s2.worktree, "node_modules"));

  // Slot 3: contains a merge commit in base..HEAD
  const baseSha = batch.base_commit;
  git(s3.worktree, ["checkout", "-b", "temp-merge-side", baseSha]);
  fs.writeFileSync(path.join(s3.worktree, "side.txt"), "side\n", "utf8");
  git(s3.worktree, ["add", "side.txt"]);
  git(s3.worktree, ["commit", "--no-gpg-sign", "-m", "side commit"]);
  git(s3.worktree, ["checkout", s3.branch]);
  fs.writeFileSync(path.join(s3.worktree, "main-wt.txt"), "main-wt\n", "utf8");
  git(s3.worktree, ["add", "main-wt.txt"]);
  git(s3.worktree, ["commit", "--no-gpg-sign", "-m", "slot 3 commit"]);
  git(s3.worktree, ["merge", "--no-ff", "--no-gpg-sign", "-m", "merge side", "temp-merge-side"]);
  git(s3.worktree, ["branch", "-D", "temp-merge-side"]);

  // Inspect structured status via MCP
  const statusJsonRes = await executeSimTool("propose", {
    cwd: repo,
    status: true,
    batch_id: "B1",
    json: true,
  });
  assert.equal(Boolean(statusJsonRes.isError), false, statusJsonRes.text);
  const { batches } = JSON.parse(statusJsonRes.text) as { batches: ProposalBatchStatus[] };
  assert.equal(batches.length, 1);
  assert.equal(batches[0].goal, "Fix cache eviction with O(1) get/set");
  assert.equal(batches[0].baseline, "eviction test fails on HEAD");
  const [st1, st2, st3] = batches[0].slots;

  assert.equal(st1.ready, true);
  assert.equal(st1.clean, true);
  assert.equal(st1.commits_ahead, 1);
  assert.equal(st1.has_merges, false);
  assert.equal(st1.symlinked_node_modules, false);
  assert.deepEqual(st1.queue_ids, ["Q1"]);
  assert.equal(st1.candidates.length, 1);
  assert.equal(st1.candidates[0].id, "Q1");
  assert.ok(st1.candidates[0].diff_stat.includes("src/app.py"));

  assert.equal(st2.ready, false);
  assert.equal(st2.clean, false);
  assert.equal(st2.commits_ahead, 1);
  assert.equal(st2.symlinked_node_modules, true);
  assert.ok(st2.issues.includes("dirty"));
  assert.ok(st2.issues.includes("symlinked node_modules"));
  assert.ok(st2.issues.includes("not queued"));

  assert.equal(st3.ready, false);
  assert.equal(st3.has_merges, true);
  assert.ok(st3.issues.includes("merge commits"));
  assert.ok(st3.issues.includes("not queued"));

  // Inspect Markdown status via CLI (includes goal, table, and candidate diff_stat)
  const statusCli = assertOk(runCliSync(repo, ["propose", "--status", "--batch", "B1"]));
  assert.ok(statusCli.stdout.includes("## Proposal Batch B1"));
  assert.ok(statusCli.stdout.includes("- goal: Fix cache eviction with O(1) get/set"));
  assert.ok(statusCli.stdout.includes("Q1 (awaiting feedback)"));
  assert.ok(statusCli.stdout.includes("### Candidates"));
  assert.ok(statusCli.stdout.includes("#### Q1 (slot 1 | ready)"));
  assert.ok(statusCli.stdout.includes("symlinked node_modules"));
  assert.ok(statusCli.stdout.includes("merge commits"));

  // Dismiss all clears everything (queued Q1 + dirty/merged unqueued slots) and removes .sim/proposals.json
  const dismissAll = await executeSimTool("select", {
    cwd: repo,
    batch_id: "B1",
    dismiss_all: true,
  });
  assert.equal(Boolean(dismissAll.isError), false, dismissAll.text);
  assert.equal(fs.existsSync(s1.worktree), false);
  assert.equal(fs.existsSync(s2.worktree), false);
  assert.equal(fs.existsSync(s3.worktree), false);
  assert.equal(fs.existsSync(proposalsPath(repo)), false);
});

test("end-to-end propose -> parallel queue -> select winner + falsified + dismiss loser + auto-cleanup crashed worker", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const repo = setupInitializedGitRepo();
  const baseDir = makeTempDir("sim-propose-e2e-");
  t.after(() => {
    rmDir(baseDir);
    rmDir(repo);
  });

  // 1. Prepare 4 worktrees via MCP with default base_dir (<tmpdir>/sim-propose-<project>/b1-N)
  const prep = await executeSimTool("propose", {
    cwd: repo,
    goal: "Fix bounded cache eviction to respect get() recency",
    count: 4,
    eval_cmd: "node --test",
    baseline: "2/2 cache tests fail on HEAD",
    json: true,
  });
  assert.equal(Boolean(prep.isError), false, prep.text);
  const { batch } = JSON.parse(prep.text) as { batch: ProposalBatch };
  const [s1, s2, s3, s4] = batch.slots;
  assert.equal(path.basename(path.dirname(s1.worktree)).endsWith("-b1"), false);
  assert.equal(path.basename(s1.worktree), "b1-1");

  // 2. Worker 1 implements winning approach and queues omitting observed/verdict
  fs.writeFileSync(path.join(s1.worktree, "src", "app.py"), "print('winner-lru')\n", "utf8");
  git(s1.worktree, ["add", "src/app.py"]);
  git(s1.worktree, ["commit", "--no-gpg-sign", "-m", "fix: map-based LRU"]);
  const q1 = await executeSimTool("queue", {
    cwd: s1.worktree,
    name: "Bounded cache eviction bug",
    what: "Implemented Map insertion-order LRU in src/app.py",
    files: ["src/app.py"],
    tags: ["cache"],
  });
  assert.equal(Boolean(q1.isError), false, q1.text);

  // 3. Worker 2 implements instructive failing approach (to be recorded as falsified)
  fs.writeFileSync(path.join(s2.worktree, "src", "app.py"), "print('falsified-fifo')\n", "utf8");
  git(s2.worktree, ["add", "src/app.py"]);
  git(s2.worktree, ["commit", "--no-gpg-sign", "-m", "fix: fifo eviction"]);
  const q2 = await executeSimTool("queue", {
    cwd: s2.worktree,
    name: "Bounded cache eviction bug",
    what: "Implemented FIFO eviction in src/app.py",
    files: ["src/app.py"],
    tags: ["cache"],
  });
  assert.equal(Boolean(q2.isError), false, q2.text);

  // 4. Worker 3 implements redundant approach (to be silently dismissed)
  fs.writeFileSync(path.join(s3.worktree, "src", "app.py"), "print('dismissed-extra')\n", "utf8");
  git(s3.worktree, ["add", "src/app.py"]);
  git(s3.worktree, ["commit", "--no-gpg-sign", "-m", "fix: array scan LRU"]);
  const q3 = await executeSimTool("queue", {
    cwd: s3.worktree,
    name: "Bounded cache eviction bug",
    what: "Implemented linear-scan LRU array in src/app.py",
    files: ["src/app.py"],
    tags: ["cache"],
  });
  assert.equal(Boolean(q3.isError), false, q3.text);

  // 5. Worker 4 crashes mid-flight without calling queue
  fs.writeFileSync(path.join(s4.worktree, "crash.log"), "OOM\n", "utf8");

  // Validation guards on select before mutating
  const badBoth = await executeSimTool("select", { cwd: repo, winner: "Q1", dismiss_all: true });
  assert.equal(badBoth.isError, true);
  assert.match(badBoth.text, /not both/);

  const badWinner = await executeSimTool("select", {
    cwd: repo,
    winner: "Q99",
    verdict: "fixed",
    observed: "nope",
  });
  assert.equal(badWinner.isError, true);
  assert.match(badWinner.text, /does not belong to pending candidates/);

  // 6. Selector calls select once: promotes Q1, records Q2 as falsified, dismisses Q3, cleans crashed s4, closes B1
  const selRes = await executeSimTool("select", {
    cwd: repo,
    winner: "Q1",
    verdict: "fixed",
    observed: "Map insertion-order LRU passes all cache eviction tests with O(1) operations.",
    falsified: [{ id: "Q2", observed: "FIFO eviction failed get() recency test because reads did not refresh age." }],
    json: true,
  });
  assert.equal(Boolean(selRes.isError), false, selRes.text);
  const parsed = JSON.parse(selRes.text) as {
    batch_id: string;
    winner: string;
    promoted_problem_id: string;
    falsified: string[];
    dismissed: string[];
    cleaned_orphan_slots: number[];
  };
  assert.equal(parsed.batch_id, "B1");
  assert.equal(parsed.winner, "Q1");
  assert.equal(parsed.promoted_problem_id, "P1");
  assert.deepEqual(parsed.falsified, ["Q2"]);
  assert.deepEqual(parsed.dismissed, ["Q3"]);
  assert.deepEqual(parsed.cleaned_orphan_slots, [4]);

  // Winner code landed on primary, all 4 worktrees & proposals.json gone, primary git status completely clean
  assert.equal(fs.readFileSync(path.join(repo, "src", "app.py"), "utf8"), "print('winner-lru')\n");
  assert.equal(fs.existsSync(s1.worktree), false);
  assert.equal(fs.existsSync(s2.worktree), false);
  assert.equal(fs.existsSync(s3.worktree), false);
  assert.equal(fs.existsSync(s4.worktree), false);
  assert.equal(fs.existsSync(proposalsPath(repo)), false);
  assert.equal(git(repo, ["status", "--porcelain"]), "");

  // Ledger recorded both P1A1 (fixed) and P1A2 (falsified), and pending queue is empty
  const summary = await executeSimTool("summary", { cwd: repo, include_queue: true });
  assert.equal(Boolean(summary.isError), false, summary.text);
  assert.ok(summary.text.includes("1 falsified, 1 fixed"));
  assert.equal(summary.text.includes("### Pending Queue"), false);

  const statusAfter = await executeSimTool("propose", { cwd: repo, status: true });
  assert.equal(Boolean(statusAfter.isError), false);
  assert.ok(statusAfter.text.includes("No active proposal batches."));
});

test("CLI sim select supports --winner and --falsified flags cleanly", (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const repo = setupInitializedGitRepo();
  const baseDir = makeTempDir("sim-select-cli-");
  t.after(() => {
    rmDir(baseDir);
    rmDir(repo);
  });

  assertOk(
    runCliSync(repo, [
      "propose",
      "prepare",
      "--goal",
      "Fix CLI selection",
      "--count",
      "2",
      "--base-dir",
      baseDir,
    ]),
  );
  const store = JSON.parse(fs.readFileSync(proposalsPath(repo), "utf8")) as { batches: ProposalBatch[] };
  const [s1, s2] = store.batches[0].slots;

  fs.writeFileSync(path.join(s1.worktree, "src", "app.py"), "print('cli-win')\n", "utf8");
  git(s1.worktree, ["add", "src/app.py"]);
  git(s1.worktree, ["commit", "--no-gpg-sign", "-m", "fix: cli winner"]);
  assertOk(runCliSync(s1.worktree, ["queue", "--name", "CLI bug", "--what", "Fixed CLI bug cleanly"]));

  fs.writeFileSync(path.join(s2.worktree, "src", "app.py"), "print('cli-fail')\n", "utf8");
  git(s2.worktree, ["add", "src/app.py"]);
  git(s2.worktree, ["commit", "--no-gpg-sign", "-m", "fix: cli fail"]);
  assertOk(runCliSync(s2.worktree, ["queue", "--name", "CLI bug", "--what", "Alternative broken patch"]));

  const selCli = assertOk(
    runCliSync(repo, [
      "select",
      "--winner",
      "Q1",
      "--verdict",
      "fixed",
      "--observed",
      "Winner passes all CLI tests.",
      "--falsified",
      "Q2:Broke exit code handling.",
    ]),
  );
  assert.ok(selCli.stdout.includes("Selected Q1 from B1"));
  assert.ok(selCli.stdout.includes("falsified: Promoted Q2"));
  assert.equal(fs.readFileSync(path.join(repo, "src", "app.py"), "utf8"), "print('cli-win')\n");
  assert.equal(fs.existsSync(proposalsPath(repo)), false);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
});
