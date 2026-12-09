import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { executeSimTool } from "../src/mcp.js";
import type { ProposeSelectBrief } from "../src/app/propose.js";
import { proposalsPath, type ProposalBatch } from "../src/proposals.js";
import type { ProposalBatchStatus } from "../src/git/propose.js";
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

test("propose prepare enforces guardrails (anti-recursion, dirty tree, count bounds, base_dir outside repo) via CLI & MCP", async (t) => {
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

  // 1. Invalid count rejected via MCP and CLI
  const badCountMcp = await executeSimTool("propose", { cwd: repo, count: 1 });
  assert.equal(badCountMcp.isError, true);
  assert.match(badCountMcp.text, /between 2 and 5/);

  const badCountCli = runCliSync(repo, ["propose", "prepare", "--count", "6"]);
  assert.equal(badCountCli.status, 2);
  assert.match(badCountCli.stderr, /between 2 and 5/);

  // 2. base_dir inside the Git repo is rejected
  const insideBase = await executeSimTool("propose", { cwd: repo, base_dir: path.join(repo, "nested-wt") });
  assert.equal(insideBase.isError, true);
  assert.match(insideBase.text, /must be outside the Git repository/);

  // 3. Dirty tracked primary worktree is rejected
  const appFile = path.join(repo, "src", "app.py");
  const originalApp = fs.readFileSync(appFile, "utf8");
  fs.writeFileSync(appFile, originalApp + "# dirty\n", "utf8");
  const dirtyRes = await executeSimTool("propose", { cwd: repo, base_dir: baseDir });
  assert.equal(dirtyRes.isError, true);
  assert.match(dirtyRes.text, /uncommitted tracked changes/);
  fs.writeFileSync(appFile, originalApp, "utf8");

  // 4. Clean prepare succeeds via CLI and keeps primary git status clean
  const prepCli = assertOk(
    runCliSync(repo, [
      "propose",
      "prepare",
      "--count",
      "2",
      "--slug",
      "Cache Fix!",
      "--base-dir",
      baseDir,
      "--eval-cmd",
      "python3 -m unittest",
      "--setup-cmd",
      "echo setup",
    ]),
  );
  assert.ok(prepCli.stdout.includes("## Proposal Dispatch Plan (B1)"));
  assert.ok(prepCli.stdout.includes("sim/propose-b1-cache-fix-1"));
  assert.ok(prepCli.stdout.includes("sim/propose-b1-cache-fix-2"));
  assert.ok(prepCli.stdout.includes("eval_cmd: python3 -m unittest"));
  assert.ok(prepCli.stdout.includes("setup_cmd: echo setup"));
  assert.ok(prepCli.stdout.includes("never symlink `node_modules`"));
  assert.ok(fs.existsSync(proposalsPath(repo)));

  // .sim/proposals.json must not dirty git status
  assert.equal(git(repo, ["status", "--porcelain"]), "");

  const store = JSON.parse(fs.readFileSync(proposalsPath(repo), "utf8")) as { batches: ProposalBatch[] };
  assert.equal(store.batches.length, 1);
  const slot1 = store.batches[0].slots[0];
  assert.ok(fs.existsSync(slot1.worktree));

  // 5. Anti-recursion guard: calling propose prepare or cleanup from inside a linked worktree is rejected
  const nestedMcp = await executeSimTool("propose", { cwd: slot1.worktree, action: "prepare" });
  assert.equal(nestedMcp.isError, true);
  assert.match(nestedMcp.text, /linked Git worktree/);

  const nestedCli = runCliSync(slot1.worktree, ["propose", "prepare"]);
  assert.equal(nestedCli.status, 2);
  assert.match(nestedCli.stderr, /linked Git worktree/);

  const nestedCleanup = await executeSimTool("propose", { cwd: slot1.worktree, action: "cleanup" });
  assert.equal(nestedCleanup.isError, true);
  assert.match(nestedCleanup.text, /linked Git worktree/);

  // 6. Cleanup removes unqueued slots and deletes .sim/proposals.json
  const cleanRes = assertOk(runCliSync(repo, ["propose", "cleanup", "--batch", "B1"]));
  assert.ok(cleanRes.stdout.includes("B1: cleaned"));
  assert.equal(fs.existsSync(slot1.worktree), false);
  assert.equal(fs.existsSync(proposalsPath(repo)), false);
});

test("propose status joins Q# items and detects dirty trees, merge commits, and symlinked node_modules", async (t) => {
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
    action: "prepare",
    count: 3,
    slug: "check",
    base_dir: baseDir,
    eval_cmd: "npm test",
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
    action: "status",
    batch_id: "B1",
    json: true,
  });
  assert.equal(Boolean(statusJsonRes.isError), false, statusJsonRes.text);
  const { batches } = JSON.parse(statusJsonRes.text) as { batches: ProposalBatchStatus[] };
  assert.equal(batches.length, 1);
  const [st1, st2, st3] = batches[0].slots;

  assert.equal(st1.ready, true);
  assert.equal(st1.clean, true);
  assert.equal(st1.commits_ahead, 1);
  assert.equal(st1.has_merges, false);
  assert.equal(st1.symlinked_node_modules, false);
  assert.deepEqual(st1.queue_ids, ["Q1"]);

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

  // Inspect Markdown table via CLI
  const statusCli = assertOk(runCliSync(repo, ["propose", "status", "--batch", "B1"]));
  assert.ok(statusCli.stdout.includes("## Proposal Batch B1"));
  assert.ok(statusCli.stdout.includes("Q1 (awaiting feedback)"));
  assert.ok(statusCli.stdout.includes("symlinked node_modules"));
  assert.ok(statusCli.stdout.includes("merge commits"));

  // Forced cleanup clears everything even with pending Q1
  const forceClean = await executeSimTool("propose", {
    cwd: repo,
    action: "cleanup",
    batch_id: "B1",
    force: true,
  });
  assert.equal(Boolean(forceClean.isError), false, forceClean.text);
  assert.equal(fs.existsSync(s1.worktree), false);
  assert.equal(fs.existsSync(s2.worktree), false);
  assert.equal(fs.existsSync(s3.worktree), false);
  assert.equal(fs.existsSync(proposalsPath(repo)), false);
});

test("end-to-end 3-worktree propose -> queue -> promote winner + dismiss loser -> cleanup crashed worker", async (t) => {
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

  // 1. Prepare 3 worktrees via MCP
  const prep = await executeSimTool("propose", {
    cwd: repo,
    action: "prepare",
    count: 3,
    slug: "lru",
    base_dir: baseDir,
    eval_cmd: "node --test",
    json: true,
  });
  assert.equal(Boolean(prep.isError), false, prep.text);
  const { batch } = JSON.parse(prep.text) as { batch: ProposalBatch };
  const [s1, s2, s3] = batch.slots;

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
  assert.ok(q1.text.includes("Queued Q1"));

  // 3. Worker 2 implements losing approach and queues omitting observed/verdict
  fs.writeFileSync(path.join(s2.worktree, "src", "app.py"), "print('loser-fifo')\n", "utf8");
  git(s2.worktree, ["add", "src/app.py"]);
  git(s2.worktree, ["commit", "--no-gpg-sign", "-m", "fix: fifo eviction"]);
  const q2 = await executeSimTool("queue", {
    cwd: s2.worktree,
    name: "Bounded cache eviction bug",
    what: "Implemented FIFO queue eviction in src/app.py",
    files: ["src/app.py"],
    tags: ["cache"],
  });
  assert.equal(Boolean(q2.isError), false, q2.text);
  assert.ok(q2.text.includes("Queued Q2"));

  // 4. Worker 3 crashes mid-flight without calling queue
  fs.writeFileSync(path.join(s3.worktree, "crash.log"), "OOM\n", "utf8");

  // 5. Selector promotes winner Q1 (self-contained observed, no Q# IDs) and dismisses loser Q2
  const promoWin = await executeSimTool("promote", {
    cwd: repo,
    id: "Q1",
    verdict: "fixed",
    observed: "Map insertion-order LRU passes all cache tests with minimal complexity and clean diff.",
  });
  assert.equal(Boolean(promoWin.isError), false, promoWin.text);
  assert.ok(promoWin.text.includes("Promoted Q1 -> Created P1: attempt 1 fixed"));
  assert.equal(fs.readFileSync(path.join(repo, "src", "app.py"), "utf8"), "print('winner-lru')\n");
  assert.equal(fs.existsSync(s1.worktree), false);

  // Before dismissing Q2, cleanup --batch B1 cleans orphaned s3 while refusing to remove queued s2
  const partialClean = await executeSimTool("propose", {
    cwd: repo,
    action: "cleanup",
    batch_id: "B1",
  });
  assert.equal(Boolean(partialClean.isError), false, partialClean.text);
  assert.ok(partialClean.text.includes("partially cleaned"));
  assert.ok(partialClean.text.includes("Q2"));
  assert.ok(partialClean.text.includes("dismiss: true"));
  assert.equal(fs.existsSync(s3.worktree), false, "crashed-worker orphan worktree s3 must be cleaned");
  assert.equal(fs.existsSync(s2.worktree), true, "queued worktree s2 must NOT be removed without force");
  assert.equal(fs.existsSync(proposalsPath(repo)), true, "B1 stays tracked while s2/Q2 remain");

  // Calling cleanup --batch B1 again when ONLY queued s2 remains refuses with an error
  const refusedClean = await executeSimTool("propose", {
    cwd: repo,
    action: "cleanup",
    batch_id: "B1",
  });
  assert.equal(refusedClean.isError, true);
  assert.match(refusedClean.text, /Q2/);
  assert.match(refusedClean.text, /dismiss: true/);
  assert.equal(fs.existsSync(s2.worktree), true);

  // Now Selector dismisses Q2 via promote (dismiss: true)
  const dismissLose = await executeSimTool("promote", {
    cwd: repo,
    id: "Q2",
    dismiss: true,
  });
  assert.equal(Boolean(dismissLose.isError), false, dismissLose.text);
  assert.equal(fs.existsSync(s2.worktree), false);

  // 6. Final propose cleanup (no batch_id) closes finished batch B1 and removes .sim/proposals.json
  const finalClean = await executeSimTool("propose", {
    cwd: repo,
    action: "cleanup",
  });
  assert.equal(Boolean(finalClean.isError), false, finalClean.text);
  assert.ok(finalClean.text.includes("B1: cleaned"));
  assert.equal(fs.existsSync(proposalsPath(repo)), false);

  // Primary repo is completely clean, with winner landed and P1 recorded in ledger
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  const statusAfter = await executeSimTool("propose", { cwd: repo, action: "status" });
  assert.equal(Boolean(statusAfter.isError), false);
  assert.ok(statusAfter.text.includes("No active proposal batches."));
});

test("propose select pulls locked goal/criteria/baseline, Q# metadata, diff_stat, and unqueued slots via MCP & CLI", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const repo = setupInitializedGitRepo();
  const baseDir = makeTempDir("sim-propose-select-");
  t.after(() => {
    rmDir(baseDir);
    rmDir(repo);
  });

  // 1. No active batches fails cleanly
  const emptySelect = await executeSimTool("propose", { cwd: repo, action: "select" });
  assert.equal(emptySelect.isError, true);
  assert.match(emptySelect.text, /no active proposal batches/);

  // 2. Prepare batch via CLI with locked goal, repeatable criteria, baseline, and eval-cmd
  const prepCli = assertOk(
    runCliSync(repo, [
      "propose",
      "prepare",
      "--count",
      "2",
      "--slug",
      "sel",
      "--base-dir",
      baseDir,
      "--goal",
      "Fix cache eviction bug",
      "--criteria",
      "Evicts least-recently-used key on overflow",
      "--criterion",
      "Zero external runtime dependencies",
      "--baseline",
      "2/2 cache tests fail on HEAD",
      "--eval-cmd",
      "node --test",
    ]),
  );
  assert.ok(prepCli.stdout.includes("- goal: Fix cache eviction bug"));
  assert.ok(prepCli.stdout.includes("- baseline: 2/2 cache tests fail on HEAD"));
  assert.ok(prepCli.stdout.includes("### Locked Acceptance Criteria"));
  assert.ok(prepCli.stdout.includes("- Evicts least-recently-used key on overflow"));
  assert.ok(prepCli.stdout.includes("- Zero external runtime dependencies"));

  // 3. Before any worker queues, select rejects clearly and rejects prepare-only/force flags
  const noCandRes = await executeSimTool("propose", { cwd: repo, action: "select" });
  assert.equal(noCandRes.isError, true);
  assert.match(noCandRes.text, /no queued candidates ready/);

  const badFlagMcp = await executeSimTool("propose", { cwd: repo, action: "select", goal: "drift" });
  assert.equal(badFlagMcp.isError, true);
  assert.match(badFlagMcp.text, /cannot pass goal with action 'select'/);

  const badForceCli = runCliSync(repo, ["propose", "select", "--force"]);
  assert.equal(badForceCli.status, 2);
  assert.match(badForceCli.stderr, /cannot pass --force/);

  // 4. Worker 1 commits & queues; Worker 2 stays unqueued
  const store = JSON.parse(fs.readFileSync(proposalsPath(repo), "utf8")) as { batches: ProposalBatch[] };
  const [s1, s2] = store.batches[0].slots;
  fs.writeFileSync(path.join(s1.worktree, "src", "app.py"), "print('lru-solution')\n", "utf8");
  git(s1.worktree, ["add", "src/app.py"]);
  git(s1.worktree, ["commit", "--no-gpg-sign", "-m", "fix: implement LRU cache"]);
  const q1 = await executeSimTool("queue", {
    cwd: s1.worktree,
    name: "Cache eviction bug",
    what: "Implemented Map insertion-order LRU in src/app.py",
    predicted: "Passes all cache eviction tests",
    files: ["src/app.py"],
  });
  assert.equal(Boolean(q1.isError), false, q1.text);

  // 5. Selector pulls deterministic brief via MCP (JSON + Markdown) and CLI (implicit single batch)
  const selectJson = await executeSimTool("propose", { cwd: repo, action: "select", json: true });
  assert.equal(Boolean(selectJson.isError), false, selectJson.text);
  const { brief } = JSON.parse(selectJson.text) as { brief: ProposeSelectBrief };
  assert.equal(brief.batch_id, "B1");
  assert.equal(brief.goal, "Fix cache eviction bug");
  assert.deepEqual(brief.criteria, [
    "Evicts least-recently-used key on overflow",
    "Zero external runtime dependencies",
  ]);
  assert.equal(brief.baseline, "2/2 cache tests fail on HEAD");
  assert.equal(brief.eval_cmd, "node --test");
  assert.equal(brief.candidates.length, 1);
  assert.equal(brief.candidates[0].id, "Q1");
  assert.equal(brief.candidates[0].slot, 1);
  assert.equal(brief.candidates[0].ready, true);
  assert.ok(brief.candidates[0].diff_stat.includes("src/app.py"));
  assert.equal(brief.unqueued_slots.length, 1);
  assert.equal(brief.unqueued_slots[0].index, 2);
  assert.equal(brief.unqueued_slots[0].branch, s2.branch);

  const selectCli = assertOk(runCliSync(repo, ["propose", "select", "--batch", "B1"]));
  assert.ok(selectCli.stdout.includes("## SIM Selector Brief (B1)"));
  assert.ok(selectCli.stdout.includes("Fix cache eviction bug"));
  assert.ok(selectCli.stdout.includes("Evicts least-recently-used key on overflow"));
  assert.ok(selectCli.stdout.includes("Call `summary`"));
  assert.ok(selectCli.stdout.includes("#### Q1 (slot 1 | ready)"));
  assert.ok(selectCli.stdout.includes("src/app.py"));
  assert.ok(selectCli.stdout.includes("### Unqueued Slots"));

  // 6. Clean up forced so temp repo exits cleanly
  const cleanRes = await executeSimTool("propose", { cwd: repo, action: "cleanup", batch_id: "B1", force: true });
  assert.equal(Boolean(cleanRes.isError), false, cleanRes.text);
});
