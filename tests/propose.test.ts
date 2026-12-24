import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { executeProposeStatus } from "../src/app/propose.js";
import { validateConfig } from "../src/config.js";
import {
  PROPOSE_DIR_ENV,
  PROPOSE_DIR_GIT_KEY,
  proposeProjectDirName,
  resolveProposeParentDir,
} from "../src/git/propose.js";
import { loadLedger } from "../src/ledger/store.js";
import { executeSimTool } from "../src/mcp.js";
import { loadProposalStore, proposalsPath, type ProposalBatch } from "../src/proposals.js";
import { TRANSIENT_EXCLUDE_LINES } from "../src/sync/vcs.js";
import { readUsageEvents } from "../src/usage/store.js";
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

function setupInitializedGitRepo(parentDir?: string, name?: string): string {
  const dir = parentDir && name ? path.join(parentDir, name) : makeTempDir("sim-propose-repo-");
  fs.mkdirSync(dir, { recursive: true });
  copyToyProject(dir, true);
  assertOk(runCliSync(dir, ["init", "--tools-dir", ""]));
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "--no-gpg-sign", "-m", "chore: initial repo with SIM"]);
  return dir;
}

function isolateProposeEnv(t: { after: (fn: () => void) => void }): void {
  const prevEnvDir = process.env[PROPOSE_DIR_ENV];
  const prevGlobalCfg = process.env.GIT_CONFIG_GLOBAL;
  const globalDir = makeTempDir("sim-gitconfig-");
  const globalConfig = path.join(globalDir, "gitconfig");
  fs.writeFileSync(globalConfig, "", "utf8");
  delete process.env[PROPOSE_DIR_ENV];
  process.env.GIT_CONFIG_GLOBAL = globalConfig;
  t.after(() => {
    if (prevEnvDir === undefined) {
      delete process.env[PROPOSE_DIR_ENV];
    } else {
      process.env[PROPOSE_DIR_ENV] = prevEnvDir;
    }
    if (prevGlobalCfg === undefined) {
      delete process.env.GIT_CONFIG_GLOBAL;
    } else {
      process.env.GIT_CONFIG_GLOBAL = prevGlobalCfg;
    }
    rmDir(globalDir);
  });
}

test("propose prepare enforces guardrails (required goal, anti-recursion, dirty tree, count bounds, removed base_dir) via CLI & MCP", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  isolateProposeEnv(t);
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

  // 2. Invalid count rejected via MCP and CLI, and >5 counts (e.g. 8-run factorial batch) succeed
  const badCountMcp = await executeSimTool("propose", { cwd: repo, goal: "Fix cache", count: 1 });
  assert.equal(badCountMcp.isError, true);
  assert.match(badCountMcp.text, /between 2 and 16/);

  const badCountCli = runCliSync(repo, ["propose", "prepare", "--goal", "Fix cache", "--count", "17"]);
  assert.equal(badCountCli.status, 2);
  assert.match(badCountCli.stderr, /between 2 and 16/);

  const factorialPrep = await executeSimTool("propose", { cwd: repo, goal: "8-run factorial sweep", count: 8 });
  assert.equal(Boolean(factorialPrep.isError), false, factorialPrep.text);
  assert.ok(factorialPrep.text.includes("sim/propose-b1-8"));
  const factorialDismiss = await executeSimTool("select", { cwd: repo, batch_id: "B1", dismiss_all: true });
  assert.equal(Boolean(factorialDismiss.isError), false, factorialDismiss.text);

  const maxCountCli = assertOk(runCliSync(repo, ["propose", "prepare", "--goal", "16-run factorial sweep", "--count", "16"]));
  assert.ok(maxCountCli.stdout.includes("sim/propose-b1-16"));
  assertOk(runCliSync(repo, ["select", "--batch-id", "B1", "--dismiss-all"]));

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
  isolateProposeEnv(t);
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
  const q1 = await executeSimTool("record", {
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
  isolateProposeEnv(t);
  const repo = setupInitializedGitRepo();
  t.after(() => {
    rmDir(repo);
  });

  // 1. Prepare 4 worktrees via MCP with default tmpdir (<tmpdir>/sim-<project>-<shortHash>/b1-N)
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
  assert.equal(path.basename(path.dirname(s1.worktree)), proposeProjectDirName(fs.realpathSync(repo)));
  assert.match(path.basename(path.dirname(s1.worktree)), /^sim-sim-propose-repo-.*-[0-9a-f]{6}$/);
  assert.equal(path.basename(s1.worktree), "b1-1");

  // 2. Worker 1 implements winning approach and queues omitting observed/verdict
  fs.writeFileSync(path.join(s1.worktree, "src", "app.py"), "print('winner-lru')\n", "utf8");
  git(s1.worktree, ["add", "src/app.py"]);
  git(s1.worktree, ["commit", "--no-gpg-sign", "-m", "fix: map-based LRU"]);
  const q1 = await executeSimTool("record", {
    cwd: s1.worktree,
    name: "Bounded cache eviction bug",
    what: "Implemented Map insertion-order LRU in src/app.py",
    files: ["src/app.py"],
  });
  assert.equal(Boolean(q1.isError), false, q1.text);

  // Guard: workers inside an active proposal slot cannot bypass Selector with promote: true
  const bypassRes = await executeSimTool("record", {
    cwd: s1.worktree,
    name: "Bypass attempt",
    what: "Tried direct promote inside proposal slot",
    observed: "Should fail",
    verdict: "fixed",
    promote: true,
  });
  assert.equal(bypassRes.isError, true);
  assert.match(bypassRes.text, /active proposal batch B1/);

  // 3. Worker 2 implements instructive failing approach (to be recorded as falsified)
  fs.writeFileSync(path.join(s2.worktree, "src", "app.py"), "print('falsified-fifo')\n", "utf8");
  git(s2.worktree, ["add", "src/app.py"]);
  git(s2.worktree, ["commit", "--no-gpg-sign", "-m", "fix: fifo eviction"]);
  const q2 = await executeSimTool("record", {
    cwd: s2.worktree,
    name: "Bounded cache eviction bug",
    what: "Implemented FIFO eviction in src/app.py",
    files: ["src/app.py"],
  });
  assert.equal(Boolean(q2.isError), false, q2.text);

  // 4. Worker 3 implements redundant approach (to be silently dismissed)
  fs.writeFileSync(path.join(s3.worktree, "src", "app.py"), "print('dismissed-extra')\n", "utf8");
  git(s3.worktree, ["add", "src/app.py"]);
  git(s3.worktree, ["commit", "--no-gpg-sign", "-m", "fix: array scan LRU"]);
  const q3 = await executeSimTool("record", {
    cwd: s3.worktree,
    name: "Bounded cache eviction bug",
    what: "Implemented linear-scan LRU array in src/app.py",
    files: ["src/app.py"],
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
  isolateProposeEnv(t);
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
  assertOk(runCliSync(s1.worktree, ["record", "--name", "CLI bug", "--what", "Fixed CLI bug cleanly"]));

  fs.writeFileSync(path.join(s2.worktree, "src", "app.py"), "print('cli-fail')\n", "utf8");
  git(s2.worktree, ["add", "src/app.py"]);
  git(s2.worktree, ["commit", "--no-gpg-sign", "-m", "fix: cli fail"]);
  assertOk(runCliSync(s2.worktree, ["record", "--name", "CLI bug", "--what", "Alternative broken patch"]));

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

test("propose placement stays untracked: config.json drops legacy propose_dir, CLI rejects --propose-dir, and exclude lists .sim/worktrees/", (t) => {
  assert.ok((TRANSIENT_EXCLUDE_LINES as readonly string[]).includes(".sim/worktrees/"));
  assert.equal((TRANSIENT_EXCLUDE_LINES as readonly string[]).includes(".sim/local.json"), false);

  // Legacy propose_dir key in .sim/config.json is ignored/stripped cleanly without error
  const cleaned = validateConfig({ propose_dir: ".sim/worktrees" } as Record<string, unknown>);
  assert.equal(Object.hasOwn(cleaned, "propose_dir"), false);

  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  isolateProposeEnv(t);
  const repo = setupInitializedGitRepo();
  t.after(() => rmDir(repo));

  // CLI rejects removed --propose-dir flag
  const badFlag = runCliSync(repo, ["init", "--propose-dir", ".sim/worktrees"]);
  assert.equal(badFlag.status, 2);
  assert.match(badFlag.stderr, /unknown option "--propose-dir"/);
});

test("propose auto-repairs .git/info/exclude in tracked repos, runs full lifecycle inside .sim/worktrees via git config, and cleans empty dirs", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  isolateProposeEnv(t);
  const repo = setupInitializedGitRepo();
  t.after(() => rmDir(repo));

  // Configure untracked per-repo sim.proposeDir in .git/config (tracked files stay untouched)
  git(repo, ["config", "--local", PROPOSE_DIR_GIT_KEY, ".sim/worktrees/large-builds"]);
  assert.equal(git(repo, ["status", "--porcelain"]), "");

  // Simulate an older tracked repo whose .git/info/exclude lacks .sim/worktrees/
  const excludeFile = path.join(repo, ".git", "info", "exclude");
  const stripped = fs
    .readFileSync(excludeFile, "utf8")
    .split(/\r?\n/)
    .filter((l) => !l.includes(".sim/worktrees"))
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
  const q1 = await executeSimTool("record", {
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

test("propose resolves git config --local > SIM_PROPOSE_DIR > git config --global > tmpdir, isolates same-name repos on shared mounts, and validates paths", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  isolateProposeEnv(t);
  const sharedMount = makeTempDir("sim-shared-mount-");
  const globalMount = makeTempDir("sim-global-mount-");
  const parentA = makeTempDir("sim-parent-a-");
  const parentB = makeTempDir("sim-parent-b-");
  const repoA = setupInitializedGitRepo(parentA, "same-app");
  const repoB = setupInitializedGitRepo(parentB, "same-app");
  t.after(() => {
    rmDir(sharedMount);
    rmDir(globalMount);
    rmDir(parentA);
    rmDir(parentB);
  });

  const slugA = proposeProjectDirName(fs.realpathSync(repoA));
  const slugB = proposeProjectDirName(fs.realpathSync(repoB));
  assert.match(slugA, /^sim-same-app-[0-9a-f]{6}$/);
  assert.match(slugB, /^sim-same-app-[0-9a-f]{6}$/);
  assert.notEqual(slugA, slugB, "same-basename repos must get distinct hashes");

  // 1. Default falls back to <tmpdir>/sim-<project>-<shortHash>
  assert.equal(
    fs.realpathSync(path.dirname(resolveProposeParentDir({ simRoot: repoA, primaryTop: repoA }))),
    fs.realpathSync(os.tmpdir()),
  );
  assert.equal(path.basename(resolveProposeParentDir({ simRoot: repoA, primaryTop: repoA })), slugA);

  // 2. git config --global beats default (both external mount and .sim/worktrees)
  git(repoA, ["config", "--global", PROPOSE_DIR_GIT_KEY, globalMount]);
  assert.equal(
    resolveProposeParentDir({ simRoot: repoA, primaryTop: repoA }),
    path.join(globalMount, slugA),
  );

  // 3. SIM_PROPOSE_DIR beats git config --global; blank SIM_PROPOSE_DIR falls through to --global
  process.env[PROPOSE_DIR_ENV] = "   ";
  assert.equal(
    resolveProposeParentDir({ simRoot: repoA, primaryTop: repoA }),
    path.join(globalMount, slugA),
  );
  process.env[PROPOSE_DIR_ENV] = sharedMount;
  assert.equal(
    resolveProposeParentDir({ simRoot: repoA, primaryTop: repoA }),
    path.join(sharedMount, slugA),
  );

  // 4. Two same-basename repos share SIM_PROPOSE_DIR concurrently without colliding; select cleans only each project subdir
  const prepA = await executeSimTool("propose", { cwd: repoA, goal: "Shared mount repo A", count: 2 });
  assert.equal(Boolean(prepA.isError), false, prepA.text);
  const prepB = await executeSimTool("propose", { cwd: repoB, goal: "Shared mount repo B", count: 2 });
  assert.equal(Boolean(prepB.isError), false, prepB.text);

  const batchA = loadProposalStore(repoA).batches[0];
  const batchB = loadProposalStore(repoB).batches[0];
  const projDirA = path.join(fs.realpathSync(sharedMount), slugA);
  const projDirB = path.join(fs.realpathSync(sharedMount), slugB);
  assert.equal(fs.realpathSync(path.dirname(batchA.slots[0].worktree)), projDirA);
  assert.equal(fs.realpathSync(path.dirname(batchB.slots[0].worktree)), projDirB);
  assert.equal(path.basename(batchA.slots[0].worktree), "b1-1");
  assert.equal(path.basename(batchB.slots[0].worktree), "b1-1");

  const dismissA = await executeSimTool("select", { cwd: repoA, dismiss_all: true });
  assert.equal(Boolean(dismissA.isError), false, dismissA.text);
  assert.equal(fs.existsSync(projDirA), false, "empty per-project subdir removed on select");
  assert.equal(fs.existsSync(projDirB), true, "sibling repo subdir preserved");
  assert.equal(fs.existsSync(sharedMount), true, "shared mount root preserved");

  const dismissB = await executeSimTool("select", { cwd: repoB, dismiss_all: true });
  assert.equal(Boolean(dismissB.isError), false, dismissB.text);
  assert.equal(fs.existsSync(projDirB), false);
  assert.equal(fs.existsSync(sharedMount), true);

  // 5. git config --local beats SIM_PROPOSE_DIR and git config --global
  git(repoA, ["config", "--local", PROPOSE_DIR_GIT_KEY, ".sim/worktrees"]);
  const prepLocal = await executeSimTool("propose", { cwd: repoA, goal: "Local overrides env", count: 2 });
  assert.equal(Boolean(prepLocal.isError), false, prepLocal.text);
  const localBatch = loadProposalStore(repoA).batches[0];
  assert.equal(
    fs.realpathSync(path.dirname(localBatch.slots[0].worktree)),
    path.join(fs.realpathSync(repoA), ".sim", "worktrees"),
  );
  const dismissLocal = await executeSimTool("select", { cwd: repoA, dismiss_all: true });
  assert.equal(Boolean(dismissLocal.isError), false, dismissLocal.text);
  assert.equal(fs.existsSync(path.join(repoA, ".sim", "worktrees")), false);

  // 6. git config --global also supports ".sim/worktrees" across repos
  git(repoA, ["config", "--local", "--unset", PROPOSE_DIR_GIT_KEY]);
  delete process.env[PROPOSE_DIR_ENV];
  git(repoA, ["config", "--global", PROPOSE_DIR_GIT_KEY, ".sim/worktrees"]);
  assert.equal(
    resolveProposeParentDir({ simRoot: repoB, primaryTop: repoB }),
    path.join(repoB, ".sim", "worktrees"),
  );

  // 7. Rejects empty git config value and unignored in-repo paths across local, env, and global
  git(repoA, ["config", "--local", PROPOSE_DIR_GIT_KEY, ""]);
  assert.throws(
    () => resolveProposeParentDir({ simRoot: repoA, primaryTop: repoA }),
    /cannot be empty/,
  );

  for (const badPath of [path.join(repoA, "bad-dir"), "nested-wt", ".sim/other", "."]) {
    git(repoA, ["config", "--local", PROPOSE_DIR_GIT_KEY, badPath]);
    const badRes = await executeSimTool("propose", { cwd: repoA, goal: "Reject bad local path", count: 2 });
    assert.equal(badRes.isError, true, `expected rejection for local git config=${badPath}`);
    assert.match(badRes.text, /git config --local sim\.proposeDir/);
  }
  git(repoA, ["config", "--local", "--unset", PROPOSE_DIR_GIT_KEY]);

  process.env[PROPOSE_DIR_ENV] = "nested-wt";
  const badEnvRes = await executeSimTool("propose", { cwd: repoA, goal: "Reject bad env path", count: 2 });
  assert.equal(badEnvRes.isError, true);
  assert.match(badEnvRes.text, /SIM_PROPOSE_DIR/);
  delete process.env[PROPOSE_DIR_ENV];

  // 8. Leading ~/ expands to os.homedir() cleanly when outside repo
  const tildeResolved = resolveProposeParentDir({
    simRoot: repoA,
    primaryTop: repoA,
    env: { [PROPOSE_DIR_ENV]: "~/sim-worktrees-test" },
  });
  assert.equal(tildeResolved, path.join(os.homedir(), "sim-worktrees-test", slugA));

  // 9. Unsetting global falls back cleanly to os.tmpdir()/sim-<project>-<shortHash>
  git(repoA, ["config", "--global", "--unset", PROPOSE_DIR_GIT_KEY]);
  const prepDefault = await executeSimTool("propose", { cwd: repoA, goal: "Fallback tmpdir", count: 2 });
  assert.equal(Boolean(prepDefault.isError), false, prepDefault.text);
  const defBatch = loadProposalStore(repoA).batches[0];
  const expectedTmpProj = path.join(fs.realpathSync(os.tmpdir()), slugA);
  assert.equal(fs.realpathSync(path.dirname(defBatch.slots[0].worktree)), expectedTmpProj);
  const dismissDef = await executeSimTool("select", { cwd: repoA, dismiss_all: true });
  assert.equal(Boolean(dismissDef.isError), false, dismissDef.text);
  assert.equal(fs.existsSync(expectedTmpProj), false);
});

test("select forces reverted=true on falsified losers, rejects falsified winner, and enforces git config --includes", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  isolateProposeEnv(t);
  const repo = setupInitializedGitRepo();
  const incDir = makeTempDir("sim-inc-mount-");
  const incFile = path.join(incDir, "extra.gitconfig");
  fs.writeFileSync(incFile, `[sim]\n\tproposeDir = ${incDir}\n`, "utf8");
  t.after(() => {
    rmDir(incDir);
    rmDir(repo);
  });

  // git config --includes resolves included [sim] proposeDir
  git(repo, ["config", "--local", "include.path", incFile]);
  assert.equal(
    resolveProposeParentDir({ simRoot: repo, primaryTop: repo }),
    path.join(incDir, proposeProjectDirName(fs.realpathSync(repo))),
  );
  git(repo, ["config", "--local", "--unset", "include.path"]);

  // Prepare 2-slot batch; worker 1 queues winner with reverted: true, worker 2 queues falsified loser with reverted: false
  const prep = await executeSimTool("propose", { cwd: repo, goal: "Guard select reverted polarity", count: 2 });
  assert.equal(Boolean(prep.isError), false, prep.text);
  const batch = loadProposalStore(repo).batches[0];
  const [s1, s2] = batch.slots;

  fs.writeFileSync(path.join(s1.worktree, "winner.txt"), "win\n", "utf8");
  git(s1.worktree, ["add", "winner.txt"]);
  git(s1.worktree, ["commit", "--no-gpg-sign", "-m", "feat: winner commit"]);
  assert.equal(
    Boolean(
      (
        await executeSimTool("record", {
          cwd: s1.worktree,
          name: "Select polarity check",
          what: "Winner queued with reverted: true",
          reverted: true,
        })
      ).isError,
    ),
    false,
  );

  fs.writeFileSync(path.join(s2.worktree, "loser.txt"), "should-never-land\n", "utf8");
  git(s2.worktree, ["add", "loser.txt"]);
  git(s2.worktree, ["commit", "--no-gpg-sign", "-m", "feat: falsified loser commit"]);
  assert.equal(
    Boolean(
      (
        await executeSimTool("record", {
          cwd: s2.worktree,
          name: "Select polarity check",
          what: "Loser queued with reverted: false",
          reverted: false,
        })
      ).isError,
    ),
    false,
  );

  // Reject selecting winner with verdict 'falsified'
  const badWinner = await executeSimTool("select", {
    cwd: repo,
    winner: "Q1",
    verdict: "falsified",
    observed: "Should not select falsified as winner",
  });
  assert.equal(badWinner.isError, true);
  assert.match(badWinner.text, /cannot select Q1 as 'winner' with verdict 'falsified'/);

  // Valid select lands Q1 (despite queued reverted: true) and drops Q2 (despite queued reverted: false)
  const sel = await executeSimTool("select", {
    cwd: repo,
    winner: "Q1",
    verdict: "fixed",
    observed: "Winner landed cleanly.",
    falsified: [{ id: "Q2", observed: "Loser failed benchmarks." }],
  });
  assert.equal(Boolean(sel.isError), false, sel.text);
  assert.equal(fs.existsSync(path.join(repo, "winner.txt")), true, "winner must be landed");
  assert.equal(fs.existsSync(path.join(repo, "loser.txt")), false, "falsified loser must NEVER be cherry-picked onto primary");
  assert.equal(git(repo, ["status", "--porcelain"]), "");
});

test("select carries over winning linked-worktree .sim/skill-drafts/ while keeping git clean and discarding loser drafts", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  assert.ok((TRANSIENT_EXCLUDE_LINES as readonly string[]).includes(".sim/skill-drafts/"));
  isolateProposeEnv(t);
  const repo = setupInitializedGitRepo();
  t.after(() => rmDir(repo));

  const prep = await executeSimTool("propose", {
    cwd: repo,
    goal: "Carry over winning worker skill drafts",
    count: 2,
  });
  assert.equal(Boolean(prep.isError), false, prep.text);
  const [s1, s2] = loadProposalStore(repo).batches[0].slots;

  // Winner writes code + a valid scratchpad draft in .sim/skill-drafts/probe.md, then runs `git add -A`
  fs.writeFileSync(path.join(s1.worktree, "src", "app.py"), "print('winner-with-draft')\n", "utf8");
  fs.mkdirSync(path.join(s1.worktree, ".sim", "skill-drafts"), { recursive: true });
  const winnerDraft = "---\nname: probe\ndescription: Inspect live state.\n---\n\n# probe\n\nRun probe.\n";
  fs.writeFileSync(path.join(s1.worktree, ".sim", "skill-drafts", "probe.md"), winnerDraft, "utf8");
  git(s1.worktree, ["add", "-A"]);
  git(s1.worktree, ["commit", "--no-gpg-sign", "-m", "feat: winner with draft"]);
  assert.equal(git(s1.worktree, ["status", "--porcelain"]), "", "linked worktree must exclude .sim/skill-drafts/");
  assert.equal(
    git(s1.worktree, ["show", "--name-only", "--pretty=format:", "HEAD"]).includes("skill-drafts"),
    false,
    "git add -A must never commit .sim/skill-drafts/",
  );
  const q1 = await executeSimTool("record", {
    cwd: s1.worktree,
    name: "Carry over winner drafts",
    what: "Added probe helper and drafted skill",
  });
  assert.equal(Boolean(q1.isError), false, q1.text);

  // Loser writes its own competing draft in .sim/skill-drafts/loser.md
  fs.writeFileSync(path.join(s2.worktree, "src", "app.py"), "print('loser-with-draft')\n", "utf8");
  fs.mkdirSync(path.join(s2.worktree, ".sim", "skill-drafts"), { recursive: true });
  fs.writeFileSync(
    path.join(s2.worktree, ".sim", "skill-drafts", "loser.md"),
    "---\nname: loser\ndescription: Discarded draft.\n---\n\n# loser\n",
    "utf8",
  );
  git(s2.worktree, ["add", "-A"]);
  git(s2.worktree, ["commit", "--no-gpg-sign", "-m", "feat: loser with draft"]);
  const q2 = await executeSimTool("record", {
    cwd: s2.worktree,
    name: "Carry over winner drafts",
    what: "Alternative loser patch with draft",
  });
  assert.equal(Boolean(q2.isError), false, q2.text);

  // Select Q1: carries probe.md to primary, drops loser.md with s2, leaves git status clean
  const sel = await executeSimTool("select", {
    cwd: repo,
    winner: "Q1",
    verdict: "fixed",
    observed: "Winner landed cleanly and carried over probe draft.",
  });
  assert.equal(Boolean(sel.isError), false, sel.text);
  assert.match(sel.text, /carried over 1 skill draft\(s\) to \.sim\/skill-drafts\/ \(probe\.md\)/);
  assert.equal(fs.readFileSync(path.join(repo, ".sim", "skill-drafts", "probe.md"), "utf8"), winnerDraft);
  assert.equal(fs.existsSync(path.join(repo, ".sim", "skill-drafts", "loser.md")), false);
  assert.equal(git(repo, ["status", "--porcelain"]), "");

  // Coordinator promotes the carried-over draft via check_tools(promote: true)
  const promoted = await executeSimTool("check_tools", { cwd: repo, promote: true });
  assert.equal(Boolean(promoted.isError), false, promoted.text);
  assert.match(promoted.text, /Promoted \.sim\/skill-drafts\/probe\.md -> \.agents\/skills\/probe\/SKILL\.md/);
  assert.equal(fs.readFileSync(path.join(repo, ".agents", "skills", "probe", "SKILL.md"), "utf8"), winnerDraft);
  assert.equal(fs.existsSync(path.join(repo, ".sim", "skill-drafts", "probe.md")), false);
});

test("select unifies winner and falsified candidates onto one shared P# even with distinct worker names, and supports problem_id/name overrides", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  isolateProposeEnv(t);
  const repo = setupInitializedGitRepo();
  t.after(() => rmDir(repo));

  // Helper to commit a change in a slot and stage Q#
  async function commitAndStage(
    worktree: string,
    file: string,
    content: string,
    recordArgs: Record<string, unknown>,
  ): Promise<void> {
    fs.writeFileSync(path.join(worktree, file), content, "utf8");
    git(worktree, ["add", file]);
    git(worktree, ["commit", "--no-gpg-sign", "-m", `feat: ${file}`]);
    const res = await executeSimTool("record", { cwd: worktree, ...recordArgs });
    assert.equal(Boolean(res.isError), false, res.text);
  }

  // 1. Batch B1: 3 workers queue with distinct approach-specific names -> select auto-unifies onto P1 + deduplicates usage problem_ids
  assert.equal(
    Boolean((await executeSimTool("propose", { cwd: repo, goal: "Stage 1 anomaly detector", count: 3 })).isError),
    false,
  );
  const b1Slots = loadProposalStore(repo).batches[0].slots;
  await commitAndStage(b1Slots[0].worktree, "s1.txt", "adaptive\n", {
    name: "Stage 1 detector: adaptive threshold",
    what: "Adaptive threshold detector",
  });
  await commitAndStage(b1Slots[1].worktree, "s1.txt", "zscore\n", {
    name: "Stage 1 detector: z-score control",
    what: "Z-score detector",
  });
  await commitAndStage(b1Slots[2].worktree, "s1.txt", "quantile\n", {
    name: "Stage 1 detector: fixed quantile",
    what: "Fixed quantile detector",
  });

  // Validation guards before mutation: both problem_id & name, empty values, invalid problem_id
  const badBoth = await executeSimTool("select", {
    cwd: repo,
    winner: "Q1",
    verdict: "fixed",
    observed: "ok",
    problem_id: "P1",
    name: "Override",
  });
  assert.equal(badBoth.isError, true);
  assert.match(badBoth.text, /either 'problem_id' or 'name', not both/);

  const badEmptyName = await executeSimTool("select", {
    cwd: repo,
    winner: "Q1",
    verdict: "fixed",
    observed: "ok",
    name: "   ",
  });
  assert.equal(badEmptyName.isError, true);
  assert.match(badEmptyName.text, /'name' must be a non-empty string/);

  const badEmptyPid = await executeSimTool("select", {
    cwd: repo,
    winner: "Q1",
    verdict: "fixed",
    observed: "ok",
    problem_id: "   ",
  });
  assert.equal(badEmptyPid.isError, true);
  assert.match(badEmptyPid.text, /'problem_id' must be a non-empty P# string/);

  const badPunctName = await executeSimTool("select", {
    cwd: repo,
    winner: "Q1",
    verdict: "fixed",
    observed: "ok",
    name: "---",
  });
  assert.equal(badPunctName.isError, true);
  assert.match(badPunctName.text, /'name' must contain at least one letter or digit/);

  const badDismissWithName = await executeSimTool("select", {
    cwd: repo,
    dismiss_all: true,
    name: "Unused title",
  });
  assert.equal(badDismissWithName.isError, true);
  assert.match(badDismissWithName.text, /unless 'falsified' entries are provided/);

  const badDismissWithPid = await executeSimTool("select", {
    cwd: repo,
    dismiss_all: true,
    problem_id: "P1",
  });
  assert.equal(badDismissWithPid.isError, true);
  assert.match(badDismissWithPid.text, /unless 'falsified' entries are provided/);

  const badMissingPid = await executeSimTool("select", {
    cwd: repo,
    winner: "Q1",
    verdict: "fixed",
    observed: "ok",
    problem_id: "P99",
  });
  assert.equal(badMissingPid.isError, true);
  assert.match(badMissingPid.text, /P99/);
  assert.equal(fs.existsSync(b1Slots[0].worktree), true, "dry-run failure must not remove worktrees");
  assert.equal(fs.existsSync(path.join(repo, "s1.txt")), false, "dry-run failure must not land winner");

  // Auto-unify with NO problem_id/name override: creates exactly P1 with 3 attempts
  const selB1 = await executeSimTool("select", {
    cwd: repo,
    winner: "Q1",
    verdict: "fixed",
    observed: "Adaptive threshold achieved 0.96 F1.",
    falsified: [
      { id: "Q2", observed: "Z-score had 0.62 F1 with high false positives." },
      { id: "Q3", observed: "Fixed quantile drifted under scene luminance shifts." },
    ],
  });
  assert.equal(Boolean(selB1.isError), false, selB1.text);
  let ledger = loadLedger(repo);
  assert.equal(ledger.problems.length, 1, "B1 must create exactly one P# for winner + falsified slots");
  assert.equal(ledger.problems[0].id, "P1");
  assert.deepEqual(
    ledger.problems[0].attempts.map((a) => a.verdict),
    ["fixed", "falsified", "falsified"],
  );
  const selectEvents1 = readUsageEvents(repo).events.filter((e) => e.tool === "select" && e.ok);
  assert.deepEqual(selectEvents1[selectEvents1.length - 1].problem_ids, ["P1"]);

  // 2. Batch B2: explicit `name` override replaces approach-specific slot names with one clean problem title
  assert.equal(
    Boolean((await executeSimTool("propose", { cwd: repo, goal: "Stage 2 visual reviewer", count: 2 })).isError),
    false,
  );
  const b2Slots = loadProposalStore(repo).batches[0].slots;
  await commitAndStage(b2Slots[0].worktree, "s2.txt", "rubric\n", {
    name: "Stage 2: structured rubric variant",
    what: "Structured rubric prompt",
  });
  await commitAndStage(b2Slots[1].worktree, "s2.txt", "freeform\n", {
    name: "Stage 2: freeform critique variant",
    what: "Freeform critique prompt",
  });
  const selB2 = await executeSimTool("select", {
    cwd: repo,
    winner: "Q1",
    verdict: "fixed",
    observed: "Structured rubric caught 10/10 defects.",
    name: "Stage 2 visual-reviewer workflow",
    falsified: [{ id: "Q2", observed: "Freeform critique missed 4/10 subtle lighting regressions." }],
  });
  assert.equal(Boolean(selB2.isError), false, selB2.text);
  ledger = loadLedger(repo);
  assert.equal(ledger.problems.length, 2);
  assert.equal(ledger.problems[1].id, "P2");
  assert.equal(ledger.problems[1].name, "Stage 2 visual-reviewer workflow");
  assert.deepEqual(
    ledger.problems[1].attempts.map((a) => a.verdict),
    ["fixed", "falsified"],
  );

  // 3. Batch B3: CLI `--problem-id P1` attaches winner + falsified onto existing P1 without creating P3
  assert.equal(
    Boolean((await executeSimTool("propose", { cwd: repo, goal: "Refine Stage 1 detector", count: 2 })).isError),
    false,
  );
  const b3Slots = loadProposalStore(repo).batches[0].slots;
  await commitAndStage(b3Slots[0].worktree, "s1.txt", "adaptive-v2\n", {
    name: "Unrelated slot title A",
    what: "Hysteresis smoothing on adaptive threshold",
  });
  await commitAndStage(b3Slots[1].worktree, "s1.txt", "ema\n", {
    name: "Unrelated slot title B",
    what: "EMA smoothing on adaptive threshold",
  });
  const selB3Cli = assertOk(
    runCliSync(repo, [
      "select",
      "--winner",
      "Q1",
      "--verdict",
      "fixed",
      "--observed",
      "Hysteresis eliminated flicker.",
      "--problem-id",
      "P1",
      "--falsified",
      "Q2:EMA lagged rapid transitions by 6 frames.",
      "--json",
    ]),
  );
  const selB3Json = JSON.parse(selB3Cli.stdout) as { promoted_problem_id: string; falsified: string[] };
  assert.equal(selB3Json.promoted_problem_id, "P1");
  assert.deepEqual(selB3Json.falsified, ["Q2"]);
  const cliSelectEvents3 = readUsageEvents(repo).events.filter((e) => e.tool === "select" && e.channel === "cli" && e.ok);
  assert.deepEqual(cliSelectEvents3[cliSelectEvents3.length - 1].problem_ids, ["P1"]);
  assert.equal(cliSelectEvents3[cliSelectEvents3.length - 1].outcome, "selected");
  ledger = loadLedger(repo);
  assert.equal(ledger.problems.length, 2, "--problem-id P1 must not create a new P#");
  assert.equal(ledger.problems[0].attempts.length, 5);
  assert.deepEqual(
    ledger.problems[0].attempts.slice(3).map((a) => a.verdict),
    ["fixed", "falsified"],
  );

  // 4. Batch B4: dismiss_all + multiple falsified with distinct worker names -> one shared P# (with CLI --name)
  assert.equal(
    Boolean((await executeSimTool("propose", { cwd: repo, goal: "Experimental denoiser", count: 2 })).isError),
    false,
  );
  const b4Slots = loadProposalStore(repo).batches[0].slots;
  await commitAndStage(b4Slots[0].worktree, "d.txt", "bilateral\n", {
    name: "Denoiser: bilateral pass",
    what: "Bilateral spatial filter",
  });
  await commitAndStage(b4Slots[1].worktree, "d.txt", "temporal\n", {
    name: "Denoiser: temporal clamp",
    what: "Temporal variance clamp",
  });
  const selB4Cli = assertOk(
    runCliSync(repo, [
      "select",
      "--dismiss-all",
      "--name",
      "Experimental denoiser trade-offs",
      "--falsified",
      "Q1:Bilateral blurred fine foliage.",
      "--falsified",
      "Q2:Temporal clamp ghosted moving shadows.",
      "--json",
    ]),
  );
  const selB4Json = JSON.parse(selB4Cli.stdout) as { promoted_problem_id: string; falsified: string[] };
  assert.equal(selB4Json.promoted_problem_id, "P3");
  assert.deepEqual(selB4Json.falsified, ["Q1", "Q2"]);
  const cliSelectEvents4 = readUsageEvents(repo).events.filter((e) => e.tool === "select" && e.channel === "cli" && e.ok);
  assert.deepEqual(cliSelectEvents4[cliSelectEvents4.length - 1].problem_ids, ["P3"]);
  assert.equal(cliSelectEvents4[cliSelectEvents4.length - 1].outcome, "dismissed_all");
  ledger = loadLedger(repo);
  assert.equal(ledger.problems.length, 3);
  assert.equal(ledger.problems[2].name, "Experimental denoiser trade-offs");
  assert.deepEqual(
    ledger.problems[2].attempts.map((a) => a.verdict),
    ["falsified", "falsified"],
  );

  // 5. Batch B5: dismiss_all with no override, one slot targeting existing P2 and another using a freeform name -> both attach to P2
  assert.equal(
    Boolean((await executeSimTool("propose", { cwd: repo, goal: "Retry Stage 2 variants", count: 2 })).isError),
    false,
  );
  const b5Slots = loadProposalStore(repo).batches[0].slots;
  await commitAndStage(b5Slots[0].worktree, "s2.txt", "retry1\n", {
    name: "Ad-hoc retry name",
    what: "Retry variant 1",
  });
  await commitAndStage(b5Slots[1].worktree, "s2.txt", "retry2\n", {
    id: "P2",
    what: "Retry variant 2",
  });
  const selB5 = await executeSimTool("select", {
    cwd: repo,
    dismiss_all: true,
    falsified: [
      { id: "Q1", observed: "Retry 1 regressed precision." },
      { id: "Q2", observed: "Retry 2 timed out." },
    ],
  });
  assert.equal(Boolean(selB5.isError), false, selB5.text);
  ledger = loadLedger(repo);
  assert.equal(ledger.problems.length, 3, "unique existing P# among falsified slots must be reused instead of opening P4");
  assert.equal(ledger.problems[1].attempts.length, 4);
  assert.deepEqual(
    ledger.problems[1].attempts.slice(2).map((a) => a.verdict),
    ["falsified", "falsified"],
  );

  // 6. Batch B6: conflicting existing problem_ids under dismiss_all fail cleanly; archived problem_id/name fail dry-run before mutation;
  //    CLI --problem_id snake_case resolves conflict cleanly; name matching an existing active P# reuses it; pure dismiss_all omits promoted_problem_id
  assert.equal(Boolean((await executeSimTool("archive", { cwd: repo, id: "P3", archived: true })).isError), false);
  assert.equal(
    Boolean((await executeSimTool("propose", { cwd: repo, goal: "Conflicting target guards", count: 2 })).isError),
    false,
  );
  const b6Slots = loadProposalStore(repo).batches[0].slots;
  await commitAndStage(b6Slots[0].worktree, "c.txt", "c1\n", { id: "P1", what: "Slot targeting P1" });
  await commitAndStage(b6Slots[1].worktree, "c.txt", "c2\n", { id: "P2", what: "Slot targeting P2" });

  // Conflicting P1 vs P2 under dismiss_all without override must fail cleanly before mutating
  const conflictRes = await executeSimTool("select", {
    cwd: repo,
    dismiss_all: true,
    falsified: [
      { id: "Q1", observed: "Failed P1 variant." },
      { id: "Q2", observed: "Failed P2 variant." },
    ],
  });
  assert.equal(conflictRes.isError, true);
  assert.match(conflictRes.text, /target multiple problems \(P1, P2\)/);
  assert.equal(fs.existsSync(b6Slots[0].worktree), true);

  // Archived problem_id override (and name matching archived P3) must fail dry-run before landing winner or deleting worktrees
  const archivedPidRes = await executeSimTool("select", {
    cwd: repo,
    winner: "Q1",
    verdict: "fixed",
    observed: "ok",
    problem_id: "P3",
  });
  assert.equal(archivedPidRes.isError, true);
  assert.match(archivedPidRes.text, /P3 is archived/);
  assert.equal(fs.existsSync(path.join(repo, "c.txt")), false);
  assert.equal(fs.existsSync(b6Slots[0].worktree), true);

  const archivedNameRes = await executeSimTool("select", {
    cwd: repo,
    winner: "Q1",
    verdict: "fixed",
    observed: "ok",
    name: "Experimental denoiser trade-offs",
  });
  assert.equal(archivedNameRes.isError, true);
  assert.match(archivedNameRes.text, /P3 is archived/);
  assert.equal(fs.existsSync(path.join(repo, "c.txt")), false);

  // Resolving conflict via CLI snake_case `--problem_id P2` succeeds cleanly
  const resolvedConflictCli = assertOk(
    runCliSync(repo, [
      "select",
      "--dismiss-all",
      "--problem_id",
      "P2",
      "--falsified",
      "Q1:Conflicting slot 1 ruled out.",
      "--falsified",
      "Q2:Conflicting slot 2 ruled out.",
      "--json",
    ]),
  );
  const resolvedConflictJson = JSON.parse(resolvedConflictCli.stdout) as { promoted_problem_id: string };
  assert.equal(resolvedConflictJson.promoted_problem_id, "P2");
  ledger = loadLedger(repo);
  assert.equal(ledger.problems.length, 3);
  assert.equal(ledger.problems[1].attempts.length, 6);

  // 7. Batch B7: `name` matching an existing active P# reuses it; then Batch B8 pure --dismiss-all --json omits promoted_problem_id
  assert.equal(
    Boolean((await executeSimTool("propose", { cwd: repo, goal: "Reuse existing active name", count: 2 })).isError),
    false,
  );
  const b7Slots = loadProposalStore(repo).batches[0].slots;
  await commitAndStage(b7Slots[0].worktree, "r.txt", "reuse\n", { name: "Arbitrary worker title", what: "Matched active title" });
  const selB7 = await executeSimTool("select", {
    cwd: repo,
    winner: "Q1",
    verdict: "fixed",
    observed: "Matched existing active P2 by normalized name.",
    name: "stage 2 visual-reviewer workflow",
  });
  assert.equal(Boolean(selB7.isError), false, selB7.text);
  ledger = loadLedger(repo);
  assert.equal(ledger.problems.length, 3);
  assert.equal(ledger.problems[1].attempts.length, 7);

  assert.equal(
    Boolean((await executeSimTool("propose", { cwd: repo, goal: "Pure dismiss_all json check", count: 2 })).isError),
    false,
  );
  const pureDismissCli = assertOk(runCliSync(repo, ["select", "--dismiss-all", "--json"]));
  const pureDismissJson = JSON.parse(pureDismissCli.stdout) as Record<string, unknown>;
  assert.equal("promoted_problem_id" in pureDismissJson, false, "pure dismiss_all without falsified must omit promoted_problem_id");
  assert.equal(git(repo, ["status", "--porcelain"]), "");
});
