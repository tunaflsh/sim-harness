import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { executeProposeStatus } from "../src/app/propose.js";
import { loadLocalConfig, localConfigPath, validateConfig, validateLocalConfig } from "../src/config.js";
import { SimError } from "../src/core/errors.js";
import { executeSimTool } from "../src/mcp.js";
import { loadProposalStore, proposalsPath, type ProposalBatch } from "../src/proposals.js";
import { TRANSIENT_EXCLUDE_LINES } from "../src/sync/vcs.js";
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

test("propose prepare enforces guardrails (required goal, anti-recursion, dirty tree, count bounds, removed base_dir) via CLI & MCP", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const repo = setupInitializedGitRepo();
  const extDir = makeTempDir("sim-propose-ext-");
  t.after(() => {
    rmDir(extDir);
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

  // 3. Removed base_dir / --base-dir rejected cleanly as unknown key/flag
  const removedBaseMcp = await executeSimTool("propose", {
    cwd: repo,
    goal: "Fix cache",
    base_dir: extDir,
  });
  assert.equal(removedBaseMcp.isError, true);
  assert.match(removedBaseMcp.text, /unknown argument\(s\) for tool 'propose': base_dir/);

  const removedBaseCli = runCliSync(repo, ["propose", "prepare", "--goal", "Fix cache", "--base-dir", extDir]);
  assert.equal(removedBaseCli.status, 2);
  assert.match(removedBaseCli.stderr, /unknown option "--base-dir"/);

  // 4. Dirty tracked primary worktree is rejected
  const appFile = path.join(repo, "src", "app.py");
  const originalApp = fs.readFileSync(appFile, "utf8");
  fs.writeFileSync(appFile, originalApp + "# dirty\n", "utf8");
  const dirtyRes = await executeSimTool("propose", { cwd: repo, goal: "Fix cache" });
  assert.equal(dirtyRes.isError, true);
  assert.match(dirtyRes.text, /uncommitted tracked changes/);
  fs.writeFileSync(appFile, originalApp, "utf8");

  // 5. Clean prepare succeeds via CLI using default tmpdir and keeps primary git status clean
  const prepCli = assertOk(
    runCliSync(repo, [
      "propose",
      "prepare",
      "--goal",
      "Fix cache eviction with zero deps",
      "--count",
      "2",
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
  const fakeNodeModules = makeTempDir("sim-fake-nm-");
  t.after(() => {
    rmDir(fakeNodeModules);
    rmDir(repo);
  });

  const prep = await executeSimTool("propose", {
    cwd: repo,
    goal: "Fix cache eviction with O(1) get/set",
    count: 3,
    eval_cmd: "npm test",
    baseline: "eviction test fails on HEAD",
  });
  assert.equal(Boolean(prep.isError), false, prep.text);
  const batch = loadProposalStore(repo).batches[0];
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

  // Inspect structured status directly and Markdown status via MCP
  const statusMcp = await executeSimTool("propose", {
    cwd: repo,
    status: true,
    batch_id: "B1",
  });
  assert.equal(Boolean(statusMcp.isError), false, statusMcp.text);
  assert.ok(statusMcp.text.includes("## Proposal Batch B1"));
  const { batches } = executeProposeStatus({ simRoot: repo, batchId: "B1" });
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
  t.after(() => {
    rmDir(repo);
  });

  // 1. Prepare 4 worktrees via MCP with default tmpdir (<tmpdir>/sim-propose-<project>/b1-N)
  const prep = await executeSimTool("propose", {
    cwd: repo,
    goal: "Fix bounded cache eviction to respect get() recency",
    count: 4,
    eval_cmd: "node --test",
    baseline: "2/2 cache tests fail on HEAD",
  });
  assert.equal(Boolean(prep.isError), false, prep.text);
  const batch = loadProposalStore(repo).batches[0];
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
  });
  assert.equal(Boolean(selRes.isError), false, selRes.text);
  assert.ok(selRes.text.includes("Selected Q1 from B1: Promoted Q1 -> Created P1: attempt 1 fixed"));
  assert.ok(selRes.text.includes("falsified: Promoted Q2"));
  assert.ok(selRes.text.includes("dismissed: Dismissed Q3"));
  assert.ok(selRes.text.includes("cleanup: closed batch B1"));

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
  t.after(() => {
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

test("config.propose_dir validates portable values, resets via empty string, and excludes transient worktrees/local.json", (t) => {
  assert.ok((TRANSIENT_EXCLUDE_LINES as readonly string[]).includes(".sim/worktrees/"));
  assert.ok((TRANSIENT_EXCLUDE_LINES as readonly string[]).includes(".sim/local.json"));

  // Valid portable values
  assert.equal(validateConfig({ propose_dir: ".sim/worktrees" }).propose_dir, ".sim/worktrees");
  assert.equal(validateConfig({ propose_dir: "./.sim/worktrees/" }).propose_dir, ".sim/worktrees");
  assert.equal(validateConfig({ propose_dir: ".sim/worktrees/gpu-builds/" }).propose_dir, ".sim/worktrees/gpu-builds");

  // Empty string omits propose_dir
  const omitted = validateConfig({ propose_dir: "" });
  assert.equal(Object.hasOwn(omitted, "propose_dir"), false);
  const wsOmitted = validateConfig({ propose_dir: "   " });
  assert.equal(Object.hasOwn(wsOmitted, "propose_dir"), false);

  // Invalid portable values rejected
  for (const bad of [
    "/mnt/nvme/worktrees",
    "C:/worktrees",
    "C:\\worktrees",
    "../outside",
    ".sim/worktrees/../other",
    ".sim/worktrees/a/../b",
    ".sim/worktrees-alt",
    ".sim",
    ".sim/other",
    "nested-wt",
    "src/",
  ]) {
    assert.throws(() => validateConfig({ propose_dir: bad }), SimError, `expected reject for ${bad}`);
  }
  assert.throws(() => validateConfig({ propose_dir: 123 }), SimError);

  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const repo = setupInitializedGitRepo();
  t.after(() => rmDir(repo));

  // CLI rejects invalid propose-dir values
  const badAbs = runCliSync(repo, ["init", "--propose-dir", "/tmp/ext-wt"]);
  assert.notEqual(badAbs.status, 0);
  const badInRepo = runCliSync(repo, ["init", "--propose-dir", "nested-wt"]);
  assert.notEqual(badInRepo.status, 0);

  // CLI sets portable propose_dir, then resets and omits it with ""
  assertOk(runCliSync(repo, ["init", "--propose-dir", ".sim/worktrees/nested"]));
  const cfgSet = JSON.parse(fs.readFileSync(path.join(repo, ".sim", "config.json"), "utf8"));
  assert.equal(cfgSet.propose_dir, ".sim/worktrees/nested");

  assertOk(runCliSync(repo, ["init", "--propose-dir", ""]));
  const cfgReset = JSON.parse(fs.readFileSync(path.join(repo, ".sim", "config.json"), "utf8"));
  assert.equal(Object.hasOwn(cfgReset, "propose_dir"), false);
});

test("propose auto-repairs .git/info/exclude in tracked repos, runs full lifecycle inside .sim/worktrees/sub, and cleans empty dirs", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const repo = setupInitializedGitRepo();
  t.after(() => rmDir(repo));

  // Set nested portable propose_dir via MCP init and commit
  const initRes = await executeSimTool("init", { cwd: repo, propose_dir: ".sim/worktrees/large-builds" });
  assert.equal(Boolean(initRes.isError), false, initRes.text);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "--no-gpg-sign", "-m", "chore: configure .sim/worktrees/large-builds"]);

  // Simulate an older tracked repo whose .git/info/exclude lacks .sim/worktrees/ and .sim/local.json
  const excludeFile = path.join(repo, ".git", "info", "exclude");
  const stripped = fs
    .readFileSync(excludeFile, "utf8")
    .split(/\r?\n/)
    .filter((l) => !l.includes(".sim/worktrees") && !l.includes(".sim/local.json"))
    .join("\n");
  fs.writeFileSync(excludeFile, stripped + "\n", "utf8");

  // Prepare batch B1 inside .sim/worktrees/large-builds; primary and linked slots must be 100% clean
  const prep1 = await executeSimTool("propose", {
    cwd: repo,
    goal: "Test disk-backed nested worktree",
    count: 2,
  });
  assert.equal(Boolean(prep1.isError), false, prep1.text);
  const excludeAfter = fs.readFileSync(excludeFile, "utf8");
  assert.ok(excludeAfter.includes(".sim/worktrees/"));
  assert.ok(excludeAfter.includes(".sim/local.json"));

  const b1 = loadProposalStore(repo).batches[0];
  const worktreesRoot = path.join(fs.realpathSync(repo), ".sim", "worktrees");
  const expectedSubdir = path.join(worktreesRoot, "large-builds");
  assert.equal(fs.realpathSync(path.dirname(b1.slots[0].worktree)), expectedSubdir);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  assert.equal(git(b1.slots[0].worktree, ["status", "--porcelain"]), "");

  // Open a second concurrent batch B2 under the same directory
  const prep2 = await executeSimTool("propose", {
    cwd: repo,
    goal: "Concurrent batch B2",
    count: 2,
  });
  assert.equal(Boolean(prep2.isError), false, prep2.text);

  // Worker commits in B1 slot 1, queues, and Selector lands winner
  fs.writeFileSync(path.join(b1.slots[0].worktree, "src", "app.py"), "print('disk-backed-win')\n", "utf8");
  git(b1.slots[0].worktree, ["add", "src/app.py"]);
  git(b1.slots[0].worktree, ["commit", "--no-gpg-sign", "-m", "feat: disk-backed winner"]);
  const q1 = await executeSimTool("queue", {
    cwd: b1.slots[0].worktree,
    name: "Disk-backed worktree test",
    what: "Updated src/app.py inside .sim/worktrees/large-builds",
  });
  assert.equal(Boolean(q1.isError), false, q1.text);

  const sel1 = await executeSimTool("select", {
    cwd: repo,
    batch_id: "B1",
    winner: "Q1",
    verdict: "fixed",
    observed: "Landed cleanly from .sim/worktrees/large-builds.",
  });
  assert.equal(Boolean(sel1.isError), false, sel1.text);
  assert.equal(fs.readFileSync(path.join(repo, "src", "app.py"), "utf8"), "print('disk-backed-win')\n");

  // While B2 is still open, .sim/worktrees/large-builds must remain
  assert.equal(fs.existsSync(expectedSubdir), true);

  // Closing B2 must remove both empty large-builds/ AND empty .sim/worktrees/
  const sel2 = await executeSimTool("select", { cwd: repo, batch_id: "B2", dismiss_all: true });
  assert.equal(Boolean(sel2.isError), false, sel2.text);
  assert.equal(fs.existsSync(expectedSubdir), false);
  assert.equal(fs.existsSync(worktreesRoot), false);
  assert.equal(git(repo, ["status", "--porcelain"]), "");
});

test(".sim/local.json overrides config.json and default, stays excluded, and rejects invalid JSON/types/paths", async (t) => {
  // Unit-level validation of validateLocalConfig
  assert.deepEqual(validateLocalConfig({}), {});
  assert.deepEqual(validateLocalConfig({ propose_dir: "/mnt/nvme/wt" }), { propose_dir: "/mnt/nvme/wt" });
  assert.throws(() => validateLocalConfig(null), SimError);
  assert.throws(() => validateLocalConfig([]), SimError);
  assert.throws(() => validateLocalConfig("str"), SimError);
  assert.throws(() => validateLocalConfig({ propose_dir: 42 }), SimError);
  assert.throws(() => validateLocalConfig({ propose_dir: "" }), SimError);
  assert.throws(() => validateLocalConfig({ base_dir: "/tmp/x" }), SimError);

  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const repo = setupInitializedGitRepo();
  const extDir = makeTempDir("sim-local-nvme-");
  t.after(() => {
    rmDir(extDir);
    rmDir(repo);
  });

  // Configure config.json propose_dir to .sim/worktrees and commit
  assertOk(runCliSync(repo, ["init", "--propose-dir", ".sim/worktrees"]));
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "--no-gpg-sign", "-m", "chore: set portable propose_dir"]);

  // 1. .sim/local.json external path beats config.json and stays excluded from git status
  const localPath = localConfigPath(repo);
  fs.writeFileSync(localPath, JSON.stringify({ propose_dir: extDir }, null, 2) + "\n", "utf8");
  assert.deepEqual(loadLocalConfig(repo), { propose_dir: extDir });
  assert.equal(git(repo, ["status", "--porcelain"]), "");

  const prepExt = await executeSimTool("propose", { cwd: repo, goal: "Local external override", count: 2 });
  assert.equal(Boolean(prepExt.isError), false, prepExt.text);
  const extBatch = loadProposalStore(repo).batches[0];
  assert.equal(fs.realpathSync(path.dirname(extBatch.slots[0].worktree)), fs.realpathSync(extDir));
  assert.equal(git(repo, ["status", "--porcelain"]), "");
  const dismissExt = await executeSimTool("select", { cwd: repo, dismiss_all: true });
  assert.equal(Boolean(dismissExt.isError), false, dismissExt.text);
  assert.equal(fs.existsSync(extBatch.slots[0].worktree), false);
  // External user-owned mount directory itself is preserved
  assert.equal(fs.existsSync(extDir), true);

  // 2. .sim/local.json also accepts .sim/worktrees subdir override
  fs.writeFileSync(localPath, JSON.stringify({ propose_dir: ".sim/worktrees/local-sub" }) + "\n", "utf8");
  const prepSub = await executeSimTool("propose", { cwd: repo, goal: "Local in-repo override", count: 2 });
  assert.equal(Boolean(prepSub.isError), false, prepSub.text);
  const subBatch = loadProposalStore(repo).batches[0];
  const expectedSub = path.join(fs.realpathSync(repo), ".sim", "worktrees", "local-sub");
  assert.equal(fs.realpathSync(path.dirname(subBatch.slots[0].worktree)), expectedSub);
  const dismissSub = await executeSimTool("select", { cwd: repo, dismiss_all: true });
  assert.equal(Boolean(dismissSub.isError), false, dismissSub.text);
  assert.equal(fs.existsSync(path.join(repo, ".sim", "worktrees")), false);

  // 3. Rejects unignored in-repo paths (absolute and relative)
  for (const badPath of [path.join(repo, "bad-dir"), "nested-wt", ".sim/other", "."]) {
    fs.writeFileSync(localPath, JSON.stringify({ propose_dir: badPath }) + "\n", "utf8");
    const badRes = await executeSimTool("propose", { cwd: repo, goal: "Reject bad local path", count: 2 });
    assert.equal(badRes.isError, true, `expected rejection for local.json propose_dir=${badPath}`);
    assert.match(badRes.text, /local\.json propose_dir/);
  }

  // 4. Rejects malformed JSON and non-object JSON
  fs.writeFileSync(localPath, "{broken", "utf8");
  const badJsonRes = await executeSimTool("propose", { cwd: repo, goal: "Reject broken JSON", count: 2 });
  assert.equal(badJsonRes.isError, true);
  assert.match(badJsonRes.text, /not valid JSON/);

  fs.writeFileSync(localPath, '["array"]', "utf8");
  const badArrRes = await executeSimTool("propose", { cwd: repo, goal: "Reject array JSON", count: 2 });
  assert.equal(badArrRes.isError, true);
  assert.match(badArrRes.text, /must contain a JSON object/);

  // 5. Removing .sim/local.json and resetting config.json falls back to os.tmpdir()
  fs.rmSync(localPath, { force: true });
  assertOk(runCliSync(repo, ["init", "--propose-dir", ""]));
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "--no-gpg-sign", "-m", "chore: reset propose_dir"]);
  const prepDefault = await executeSimTool("propose", { cwd: repo, goal: "Fallback tmpdir", count: 2 });
  assert.equal(Boolean(prepDefault.isError), false, prepDefault.text);
  const defBatch = loadProposalStore(repo).batches[0];
  assert.ok(fs.realpathSync(defBatch.slots[0].worktree).startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
  const dismissDef = await executeSimTool("select", { cwd: repo, dismiss_all: true });
  assert.equal(Boolean(dismissDef.isError), false, dismissDef.text);
  assert.equal(fs.existsSync(defBatch.slots[0].worktree), false);
});
