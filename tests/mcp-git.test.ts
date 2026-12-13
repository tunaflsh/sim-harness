import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { executeSimTool } from "../src/mcp.js";
import { loadQueue } from "../src/queue.js";
import { copyToyProject, gitAvailable, makeTempDir, makeTool, rmDir } from "./helpers.js";
import { recordDirect } from "./mcp-helpers.js";

test("linked Git worktrees resolve ledger ops to primary worktree (tracked & local), reject init, and scope check_tools and promote skills locally", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }

  const base = makeTempDir("sim-wt-");
  const primary = path.join(base, "primary");
  const wt = path.join(base, "wt-feature");
  const wtLocal = path.join(base, "wt-local");
  t.after(() => {
    for (const dir of [wt, wtLocal]) {
      if (fs.existsSync(primary) && fs.existsSync(dir)) {
        spawnSync("git", ["worktree", "remove", "--force", dir], { cwd: primary, encoding: "utf8" });
      }
    }
    rmDir(base);
  });
  fs.mkdirSync(primary, { recursive: true });
  copyToyProject(primary, true);

  // 1. Tracked mode: initialize primary, commit .sim/, create linked worktree wt
  const initRes = await executeSimTool("init", { cwd: primary });
  assert.equal(Boolean(initRes.isError), false, initRes.text);
  await recordDirect({
    cwd: primary,
    name: "Baseline bug",
    what: "Initial check",
    observed: "Reproduced",
    verdict: "falsified",
  });
  spawnSync("git", ["add", "."], { cwd: primary, encoding: "utf8" });
  spawnSync("git", ["commit", "-q", "-m", "init with tracked sim"], { cwd: primary, encoding: "utf8" });

  const wtAdd = spawnSync("git", ["worktree", "add", "-q", "-b", "feat/wt", wt], { cwd: primary, encoding: "utf8" });
  assert.equal(wtAdd.status, 0, wtAdd.stderr);

  // Record snapshot of wt's checked-out .sim/ledger.json — it must remain untouched!
  const wtLedgerPath = path.join(wt, ".sim", "ledger.json");
  const wtLedgerBefore = fs.readFileSync(wtLedgerPath, "utf8");

  // Record P2 on primary AFTER wt branched — summary from wt must immediately see P2!
  await recordDirect({
    cwd: primary,
    name: "Post-branch primary bug",
    what: "Recorded on main",
    observed: "Seen on main",
    verdict: "fixed",
  });
  const wtSummary = await executeSimTool("summary", { cwd: wt });
  assert.equal(Boolean(wtSummary.isError), false, wtSummary.text);
  assert.ok(wtSummary.text.includes("Post-branch primary bug"), wtSummary.text);

  // Queueing from wt writes to primary's .sim/queue.json and promoting from primary leaves wt's ledger untouched
  const wtQueued = await executeSimTool("record", {
    cwd: path.join(wt, "src"),
    name: "Worktree discovery",
    what: "Tested in worktree",
    observed: "Recorded on primary",
    verdict: "partial",
    backfill: true,
  });
  assert.equal(Boolean(wtQueued.isError), false, wtQueued.text);
  assert.equal(fs.existsSync(path.join(primary, ".sim", "queue.json")), true);
  assert.equal(fs.existsSync(path.join(wt, ".sim", "queue.json")), false);

  // Default summary from wt or primary hides unaccepted queue; primary summary(include_queue: true) sees it
  assert.equal((await executeSimTool("summary", { cwd: wt })).text.includes("Worktree discovery"), false);
  assert.equal((await executeSimTool("summary", { cwd: primary })).text.includes("Worktree discovery"), false);
  assert.ok(
    (await executeSimTool("summary", { cwd: primary, include_queue: true })).text.includes("Worktree discovery"),
  );

  const promotedWt = await executeSimTool("record", { cwd: primary, id: "Q1", promote: true });
  assert.equal(Boolean(promotedWt.isError), false, promotedWt.text);
  assert.ok(promotedWt.text.includes("Created P3"));
  assert.ok(promotedWt.text.includes("git: committed .sim/ledger.json"));
  assert.equal(fs.readFileSync(wtLedgerPath, "utf8"), wtLedgerBefore, "linked worktree .sim/ledger.json must not be modified");
  const primarySummary = await executeSimTool("summary", { cwd: primary });
  assert.ok(primarySummary.text.includes("Worktree discovery"));

  // init inside linked worktree is rejected cleanly pointing to primary
  const wtInit = await executeSimTool("init", { cwd: wt });
  assert.equal(wtInit.isError, true);
  assert.match(wtInit.text, /cannot run 'init' inside a linked git worktree/);
  assert.ok(wtInit.text.includes(primary));

  // check_tools & promote(skills: true) in wt inspect/promote wt's own tools/ & .sim/skill-drafts/
  makeTool(wt, "wt-probe.sh", "#!/bin/sh\necho wt\n");
  const wtCheckFail = await executeSimTool("check_tools", { cwd: wt });
  assert.equal(wtCheckFail.isError, true);
  assert.ok(wtCheckFail.text.includes("tools/wt-probe.sh"));
  // Primary has no tools/wt-probe.sh so primary check_tools stays clean
  const primaryCheck = await executeSimTool("check_tools", { cwd: primary });
  assert.equal(Boolean(primaryCheck.isError), false, primaryCheck.text);

  const wtDrafts = path.join(wt, ".sim", "skill-drafts");
  fs.mkdirSync(wtDrafts, { recursive: true });
  fs.writeFileSync(
    path.join(wtDrafts, "wt-probe.md"),
    "---\nname: wt-probe\ndescription: Probe inside worktree\n---\n\n# wt-probe\n",
    "utf8",
  );
  const wtPromo = await executeSimTool("check_tools", { cwd: wt, promote: true });
  assert.equal(Boolean(wtPromo.isError), false, wtPromo.text);
  assert.equal(fs.existsSync(path.join(wt, ".agents", "skills", "wt-probe", "SKILL.md")), true);
  assert.equal(fs.existsSync(path.join(primary, ".agents", "skills", "wt-probe", "SKILL.md")), false);

  // Queueing from linked worktree after multi-commit work records exact fork base_commit, tip_commit, branch, and worktree
  const forkBase = spawnSync("git", ["rev-parse", "HEAD"], { cwd: wt, encoding: "utf8" }).stdout.trim();
  // Advance primary independently to prove merge-base still resolves the exact fork point
  fs.writeFileSync(path.join(primary, "main-only.txt"), "main\n", "utf8");
  spawnSync("git", ["add", "main-only.txt"], { cwd: primary, encoding: "utf8" });
  spawnSync("git", ["commit", "-q", "-m", "advance primary"], { cwd: primary, encoding: "utf8" });

  // Make two commits inside the linked worktree
  fs.writeFileSync(path.join(wt, "feat-1.txt"), "commit 1\n", "utf8");
  spawnSync("git", ["add", "feat-1.txt"], { cwd: wt, encoding: "utf8" });
  spawnSync("git", ["commit", "-q", "-m", "wt commit 1"], { cwd: wt, encoding: "utf8" });
  const wtCommit1 = spawnSync("git", ["rev-parse", "HEAD"], { cwd: wt, encoding: "utf8" }).stdout.trim();

  fs.writeFileSync(path.join(wt, "feat-2.txt"), "commit 2\n", "utf8");
  spawnSync("git", ["add", "feat-2.txt"], { cwd: wt, encoding: "utf8" });
  spawnSync("git", ["commit", "-q", "-m", "wt commit 2"], { cwd: wt, encoding: "utf8" });
  const wtCommit2 = spawnSync("git", ["rev-parse", "HEAD"], { cwd: wt, encoding: "utf8" }).stdout.trim();

  const wtQueue = await executeSimTool("record", {
    cwd: wt,
    name: "Queued from linked worktree",
    what: "Proposed multi-commit fix awaiting feedback",
    predicted: "Resolves flicker",
  });
  assert.equal(Boolean(wtQueue.isError), false, wtQueue.text);
  assert.equal(fs.existsSync(path.join(primary, ".sim", "queue.json")), true);
  assert.equal(fs.existsSync(path.join(wt, ".sim", "queue.json")), false);
  assert.equal((await executeSimTool("summary", { cwd: primary })).text.includes("Queued from linked worktree"), false);
  const coordSummary = await executeSimTool("summary", { cwd: primary, include_queue: true });
  assert.ok(coordSummary.text.includes("Queued from linked worktree"));
  assert.ok(coordSummary.text.includes(`git: feat/wt ${forkBase.slice(0, 7)}..${wtCommit2.slice(0, 7)}`), coordSummary.text);

  const q1Detail = await executeSimTool("find", { cwd: primary, id: "Q1" });
  assert.equal(Boolean(q1Detail.isError), false, q1Detail.text);
  assert.ok(q1Detail.text.includes(`git: branch=feat/wt base=${forkBase} tip=${wtCommit2}`), q1Detail.text);
  assert.ok(q1Detail.text.includes(`worktree: ${wt}`), q1Detail.text);

  const q1Json = loadQueue(primary).items.find((x) => x.id === "Q1")!;
  assert.equal(q1Json.branch, "feat/wt");
  assert.equal(q1Json.worktree, wt);
  assert.equal(q1Json.base_commit, forkBase);
  assert.equal(q1Json.tip_commit, wtCommit2);

  // Commit hash verification rejects nonexistent hashes, flag-like refs, and non-ancestor ranges
  const badBase = await executeSimTool("record", {
    cwd: wt,
    name: "Bad base",
    what: "Should reject bogus base",
    base_commit: "deadbeefdeadbeef",
  });
  assert.equal(badBase.isError, true);
  assert.match(badBase.text, /invalid base_commit/);

  const badTip = await executeSimTool("record", {
    cwd: wt,
    name: "Bad tip",
    what: "Should reject bogus tip",
    tip_commit: "--all",
  });
  assert.equal(badTip.isError, true);
  assert.match(badTip.text, /invalid tip_commit/);

  const swappedRange = await executeSimTool("record", {
    cwd: wt,
    name: "Swapped range",
    what: "Should reject non-ancestor base",
    base_commit: wtCommit2,
    tip_commit: wtCommit1,
  });
  assert.equal(swappedRange.isError, true);
  assert.match(swappedRange.text, /not an ancestor of tip_commit/);

  // Dismiss Q1 deterministically cleans up wt and feat/wt
  assert.equal(Boolean((await executeSimTool("record", { cwd: primary, id: "Q1", dismiss: true })).isError), false);
  assert.equal(fs.existsSync(wt), false);

  // 2. Local mode: even when linked worktree has NO .sim/ directory at all, summary & record still work and ledger is not auto-committed!
  assert.equal(Boolean((await executeSimTool("init", { cwd: primary, vcs_mode: "local" })).isError), false);
  const wtLocalAdd = spawnSync("git", ["worktree", "add", "-q", "-b", "feat/wt-local", wtLocal], {
    cwd: primary,
    encoding: "utf8",
  });
  assert.equal(wtLocalAdd.status, 0, wtLocalAdd.stderr);
  fs.rmSync(path.join(wtLocal, ".sim"), { recursive: true, force: true });
  const localSummary = await executeSimTool("summary", { cwd: wtLocal });
  assert.equal(Boolean(localSummary.isError), false, localSummary.text);
  assert.ok(localSummary.text.includes("Worktree discovery"));
  const localQueue = await executeSimTool("record", {
    cwd: wtLocal,
    name: "Local mode worktree queue",
    what: "Queued with no local .sim dir",
    observed: "Resolved to primary",
    verdict: "fixed",
    backfill: true,
  });
  assert.equal(Boolean(localQueue.isError), false, localQueue.text);
  assert.equal(fs.existsSync(path.join(wtLocal, ".sim")), false, "linked worktree must not create a local .sim/");
  const localPromote = await executeSimTool("record", { cwd: primary, id: "Q1", promote: true });
  assert.equal(Boolean(localPromote.isError), false, localPromote.text);
  assert.equal(localPromote.text.includes("committed .sim/ledger.json"), false, "local mode must not auto-commit .sim/ledger.json");
  assert.equal(fs.existsSync(path.join(wtLocal, ".sim")), false, "linked worktree must not create a local .sim/");
});

test("promote handles Git state: cherry-pick, conflicts, falsified/dismiss drop, shared worktrees, primary rebase, auto-commit, and on_pushed", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }

  const base = makeTempDir("sim-git-promo-");
  t.after(() => rmDir(base));
  const primary = path.join(base, "primary");
  fs.mkdirSync(primary, { recursive: true });
  copyToyProject(primary, true);

  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };

  assert.equal(Boolean((await executeSimTool("init", { cwd: primary })).isError), false);
  fs.writeFileSync(path.join(primary, "shared.txt"), "initial\n", "utf8");
  git(primary, "add", ".");
  git(primary, "commit", "-q", "-m", "initial commit");

  // 1. Linked worktree multi-commit land -> merges into primary, removes worktree & branch
  const wt1 = path.join(base, "wt-land");
  git(primary, "worktree", "add", "-q", "-b", "feat/land", wt1);
  fs.writeFileSync(path.join(wt1, "land-1.txt"), "one\n", "utf8");
  git(wt1, "add", "land-1.txt");
  git(wt1, "commit", "-q", "-m", "land commit 1");
  fs.writeFileSync(path.join(wt1, "land-2.txt"), "two\n", "utf8");
  git(wt1, "add", "land-2.txt");
  git(wt1, "commit", "-q", "-m", "land commit 2");

  const qLand = await executeSimTool("record", {
    cwd: wt1,
    name: "Multi-commit landing",
    what: "Implemented feature across two commits",
    observed: "Passes tests",
    verdict: "fixed",
  });
  assert.equal(Boolean(qLand.isError), false, qLand.text);

  const pLand = await executeSimTool("record", { cwd: primary, id: "Q1", promote: true });
  assert.equal(Boolean(pLand.isError), false, pLand.text);
  assert.ok(pLand.text.includes("Promoted Q1 -> Created P1: attempt 1 fixed"));
  assert.ok(pLand.text.includes("git: cherry-picked "));
  assert.ok(pLand.text.includes(`git: removed worktree ${wt1}`));
  assert.ok(pLand.text.includes("git: deleted branch feat/land"));
  assert.ok(pLand.text.includes("git: committed .sim/ledger.json"));
  assert.equal(git(primary, "status", "--porcelain"), "");
  assert.equal(fs.existsSync(path.join(primary, "land-1.txt")), true);
  assert.equal(fs.existsSync(path.join(primary, "land-2.txt")), true);
  assert.equal(fs.existsSync(wt1), false);
  assert.notEqual(spawnSync("git", ["show-ref", "--verify", "--quiet", "refs/heads/feat/land"], { cwd: primary }).status, 0);

  // 2. Cherry-pick conflict -> reports conflicted files, keeps Q# queued & ledger untouched, finishes cleanly after --continue
  const wt2 = path.join(base, "wt-conflict");
  git(primary, "worktree", "add", "-q", "-b", "feat/conflict", wt2);
  fs.writeFileSync(path.join(wt2, "shared.txt"), "from worktree\n", "utf8");
  git(wt2, "add", "shared.txt");
  git(wt2, "commit", "-q", "-m", "edit shared in wt2");

  fs.writeFileSync(path.join(primary, "shared.txt"), "from primary\n", "utf8");
  git(primary, "add", "shared.txt");
  git(primary, "commit", "-q", "-m", "edit shared in primary");

  assert.equal(
    Boolean(
      (
        await executeSimTool("record", {
          cwd: wt2,
          name: "Conflicting change",
          what: "Edited shared.txt on branch",
          predicted: "Should trigger conflict",
        })
      ).isError,
    ),
    false,
  );

  const conflictRes = await executeSimTool("record", {
    cwd: primary,
    id: "Q1",
    promote: true,
    observed: "Needs conflict resolution",
    verdict: "fixed",
  });
  assert.equal(conflictRes.isError, true);
  assert.match(conflictRes.text, /cherry-pick conflict while landing Q1/);
  assert.ok(conflictRes.text.includes("shared.txt"));
  // Q1 still in queue; ledger still has only P1
  assert.equal(fs.existsSync(path.join(primary, ".sim", "queue.json")), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(primary, ".sim", "ledger.json"), "utf8")).problems.length, 1);

  // Summary & find show conflict state; re-running without continue reports unfinished cherry-pick
  const sumConflict = await executeSimTool("summary", { cwd: primary, include_queue: true });
  assert.ok(sumConflict.text.includes("conflict pending: cherry-pick"), sumConflict.text);
  const findConflict = await executeSimTool("find", { cwd: primary, id: "Q1" });
  assert.ok(findConflict.text.includes("pending_git_op: cherry-pick"), findConflict.text);

  const midPick = await executeSimTool("record", {
    cwd: primary,
    id: "Q1",
    promote: true,
    observed: "Still mid-cherry-pick",
    verdict: "fixed",
  });
  assert.equal(midPick.isError, true);
  assert.match(midPick.text, /unfinished cherry-pick/);

  // Agent resolves conflict and stages with git add, then calls record(continue: true) — auto-continues cherry-pick, cleans up wt2 & feat/conflict, and finishes ledger!
  fs.writeFileSync(path.join(primary, "shared.txt"), "resolved both\n", "utf8");
  git(primary, "add", "shared.txt");

  const resolvedPromote = await executeSimTool("record", {
    cwd: primary,
    id: "Q1",
    continue: true,
  });
  assert.equal(Boolean(resolvedPromote.isError), false, resolvedPromote.text);
  assert.ok(resolvedPromote.text.includes("Promoted Q1 -> Created P2: attempt 1 fixed"));
  assert.ok(resolvedPromote.text.includes(`git: removed worktree ${wt2}`), resolvedPromote.text);
  assert.ok(resolvedPromote.text.includes("git: deleted branch feat/conflict"), resolvedPromote.text);
  assert.equal(fs.existsSync(wt2), false);
  assert.equal(fs.existsSync(path.join(primary, ".sim", "queue.json")), false);

  // 3. Falsified (reverted: true) from linked worktree -> records P3 in ledger, does NOT merge, removes worktree & branch
  const wt3 = path.join(base, "wt-falsified");
  git(primary, "worktree", "add", "-q", "-b", "feat/falsified", wt3);
  fs.writeFileSync(path.join(wt3, "bad-attempt.txt"), "bad\n", "utf8");
  git(wt3, "add", "bad-attempt.txt");
  git(wt3, "commit", "-q", "-m", "bad attempt");

  assert.equal(
    Boolean(
      (
        await executeSimTool("record", {
          cwd: wt3,
          name: "Failed hypothesis",
          what: "Added bad-attempt.txt",
          observed: "Did not fix bug",
          verdict: "falsified",
        })
      ).isError,
    ),
    false,
  );
  const pFalsified = await executeSimTool("record", { cwd: primary, id: "Q1", promote: true });
  assert.equal(Boolean(pFalsified.isError), false, pFalsified.text);
  assert.ok(pFalsified.text.includes("Created P3: attempt 1 falsified (reverted)"));
  assert.ok(pFalsified.text.includes(`git: removed worktree ${wt3}`));
  assert.ok(pFalsified.text.includes("git: deleted branch feat/falsified"));
  assert.equal(fs.existsSync(path.join(primary, "bad-attempt.txt")), false);
  assert.equal(fs.existsSync(wt3), false);

  // 4. Dismiss from linked worktree -> drops worktree & branch, never writes ledger
  const wt4 = path.join(base, "wt-dismiss");
  git(primary, "worktree", "add", "-q", "-b", "feat/dismiss", wt4);
  fs.writeFileSync(path.join(wt4, "noise.txt"), "noise\n", "utf8");
  git(wt4, "add", "noise.txt");
  git(wt4, "commit", "-q", "-m", "noise commit");
  await executeSimTool("record", { cwd: wt4, name: "Noisy attempt", what: "Scratch edit" });
  const dismissed = await executeSimTool("record", { cwd: primary, id: "Q1", dismiss: true });
  assert.equal(Boolean(dismissed.isError), false, dismissed.text);
  assert.ok(dismissed.text.includes("Dismissed Q1"));
  assert.ok(dismissed.text.includes(`git: removed worktree ${wt4}`));
  assert.equal(fs.existsSync(path.join(primary, "noise.txt")), false);
  assert.equal(fs.existsSync(wt4), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(primary, ".sim", "ledger.json"), "utf8")).problems.length, 3);

  // 5. Shared linked worktree: dismissing older stacked Q1 rebases Q2 on the worktree branch so promoting Q2 lands ONLY Q2!
  const wt5 = path.join(base, "wt-shared");
  git(primary, "worktree", "add", "-q", "-b", "feat/shared", wt5);
  const wt5Base = git(wt5, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(wt5, "part1.txt"), "p1\n", "utf8");
  git(wt5, "add", "part1.txt");
  git(wt5, "commit", "-q", "-m", "part 1");
  const wt5C1 = git(wt5, "rev-parse", "HEAD");
  await executeSimTool("record", {
    cwd: wt5,
    name: "Shared part 1 (to drop)",
    what: "Part 1",
    base_commit: wt5Base,
    tip_commit: wt5C1,
  });

  fs.writeFileSync(path.join(wt5, "part2.txt"), "p2\n", "utf8");
  git(wt5, "add", "part2.txt");
  git(wt5, "commit", "-q", "-m", "part 2");
  const wt5C2 = git(wt5, "rev-parse", "HEAD");
  await executeSimTool("record", {
    cwd: wt5,
    name: "Shared part 2 (to keep)",
    what: "Part 2",
    observed: "done",
    verdict: "fixed",
    base_commit: wt5C1,
    tip_commit: wt5C2,
  });

  const dropShared1 = await executeSimTool("record", { cwd: primary, id: "Q1", dismiss: true });
  assert.equal(Boolean(dropShared1.isError), false, dropShared1.text);
  assert.ok(dropShared1.text.includes("remapped Q2"), dropShared1.text);
  assert.ok(dropShared1.text.includes("still referenced by Q2"), dropShared1.text);
  assert.equal(fs.existsSync(wt5), true);
  assert.equal(fs.existsSync(path.join(wt5, "part1.txt")), false);
  assert.equal(fs.existsSync(path.join(wt5, "part2.txt")), true);

  const q2AfterRemap = loadQueue(primary).items.find((x) => x.id === "Q2")!;
  const wt5NewHead = git(wt5, "rev-parse", "HEAD");
  assert.equal(q2AfterRemap.base_commit, wt5Base);
  assert.equal(q2AfterRemap.tip_commit, wt5NewHead);

  const pShared2 = await executeSimTool("record", { cwd: primary, id: "Q2", promote: true });
  assert.equal(Boolean(pShared2.isError), false, pShared2.text);
  assert.ok(pShared2.text.includes("git: cherry-picked "));
  assert.ok(pShared2.text.includes(`git: removed worktree ${wt5}`));
  assert.equal(fs.existsSync(wt5), false);
  assert.equal(fs.existsSync(path.join(primary, "part1.txt")), false, "dismissed Q1 commit must NOT leak into primary");
  assert.equal(fs.existsSync(path.join(primary, "part2.txt")), true);

  // 5b. Auto-chaining + out-of-order cherry-pick on a shared linked worktree (NO manual base_commit/tip_commit needed!):
  const wt5b = path.join(base, "wt-out-of-order");
  git(primary, "worktree", "add", "-q", "-b", "feat/ooo", wt5b);
  const oooBase = git(wt5b, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(wt5b, "ooo-1.txt"), "o1\n", "utf8");
  git(wt5b, "add", "ooo-1.txt");
  git(wt5b, "commit", "-q", "-m", "ooo commit 1");
  const oooC1 = git(wt5b, "rev-parse", "HEAD");
  await executeSimTool("record", {
    cwd: wt5b,
    name: "OOO part 1",
    what: "First stacked commit",
  });

  fs.writeFileSync(path.join(wt5b, "ooo-2.txt"), "o2\n", "utf8");
  git(wt5b, "add", "ooo-2.txt");
  git(wt5b, "commit", "-q", "-m", "ooo commit 2");
  const oooC2 = git(wt5b, "rev-parse", "HEAD");
  await executeSimTool("record", {
    cwd: wt5b,
    name: "OOO part 2",
    what: "Second stacked commit",
    observed: "Independently verified",
    verdict: "fixed",
  });

  // Verify Q2 auto-chained base_commit = oooC1 (from Q1's tip_commit) and tip_commit = oooC2!
  const oooItems = loadQueue(primary).items;
  const oooQ1 = oooItems.find((x) => x.id === "Q1")!;
  const oooQ2 = oooItems.find((x) => x.id === "Q2")!;
  assert.equal(oooQ1.base_commit, oooBase);
  assert.equal(oooQ1.tip_commit, oooC1);
  assert.equal(oooQ2.base_commit, oooC1);
  assert.equal(oooQ2.tip_commit, oooC2);

  // Promote Q2 first: lands ONLY ooo-2.txt (never leaks ooo-1.txt!) and keeps wt5b for Q1
  const pOoo2 = await executeSimTool("record", { cwd: primary, id: "Q2", promote: true });
  assert.equal(Boolean(pOoo2.isError), false, pOoo2.text);
  assert.ok(pOoo2.text.includes("git: cherry-picked "));
  assert.ok(pOoo2.text.includes("still referenced by Q1"));
  assert.equal(fs.existsSync(path.join(primary, "ooo-1.txt")), false, "Q1 commit must NOT leak when cherry-picking Q2");
  assert.equal(fs.existsSync(path.join(primary, "ooo-2.txt")), true);
  assert.equal(fs.existsSync(wt5b), true);

  // Dismiss Q1 next: removes wt5b and feat/ooo cleanly
  const dOoo1 = await executeSimTool("record", { cwd: primary, id: "Q1", dismiss: true });
  assert.equal(Boolean(dOoo1.isError), false, dOoo1.text);
  assert.ok(dOoo1.text.includes(`git: removed worktree ${wt5b}`));
  assert.equal(fs.existsSync(wt5b), false);
  assert.equal(fs.existsSync(path.join(primary, "ooo-1.txt")), false);

  // 6. Primary stacked entries: dismissing older Q1 rebases Q2 & Q3 and remaps their SHAs; dropping HEAD resets to base!
  const stackBase = git(primary, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(primary, "stack-1.txt"), "s1\n", "utf8");
  git(primary, "add", "stack-1.txt");
  git(primary, "commit", "-q", "-m", "stack commit 1");
  const stackC1 = git(primary, "rev-parse", "HEAD");
  await executeSimTool("record", {
    cwd: primary,
    name: "Stack 1",
    what: "Added stack-1.txt",
    base_commit: stackBase,
    tip_commit: stackC1,
  });

  fs.writeFileSync(path.join(primary, "stack-2.txt"), "s2\n", "utf8");
  git(primary, "add", "stack-2.txt");
  git(primary, "commit", "-q", "-m", "stack commit 2");
  const stackC2 = git(primary, "rev-parse", "HEAD");
  await executeSimTool("record", {
    cwd: primary,
    name: "Stack 2",
    what: "Added stack-2.txt",
    base_commit: stackC1,
    tip_commit: stackC2,
  });

  fs.writeFileSync(path.join(primary, "stack-3.txt"), "s3\n", "utf8");
  git(primary, "add", "stack-3.txt");
  git(primary, "commit", "-q", "-m", "stack commit 3");
  const stackC3 = git(primary, "rev-parse", "HEAD");
  await executeSimTool("record", {
    cwd: primary,
    name: "Stack 3",
    what: "Added stack-3.txt",
    base_commit: stackC2,
    tip_commit: stackC3,
  });

  // Dismiss Q1 (oldest): rebases Q2 & Q3 onto stackBase, removes stack-1.txt commit for real, remaps Q2 & Q3; .sim/ledger.json stays clean & intact
  assert.equal(git(primary, "status", "--porcelain", "--", ".sim/ledger.json"), "");
  const ledgerBeforeRebase = fs.readFileSync(path.join(primary, ".sim", "ledger.json"), "utf8");
  const dropStack1 = await executeSimTool("record", { cwd: primary, id: "Q1", dismiss: true });
  assert.equal(Boolean(dropStack1.isError), false, dropStack1.text);
  assert.ok(dropStack1.text.includes("rebased 2 commit(s); remapped Q2, Q3"), dropStack1.text);
  assert.equal(fs.existsSync(path.join(primary, "stack-1.txt")), false);
  assert.equal(fs.existsSync(path.join(primary, "stack-2.txt")), true);
  assert.equal(fs.existsSync(path.join(primary, "stack-3.txt")), true);
  assert.equal(git(primary, "log", "--format=%s").includes("stack commit 1"), false, "stack commit 1 must be excised from history");
  assert.equal(fs.readFileSync(path.join(primary, ".sim", "ledger.json"), "utf8"), ledgerBeforeRebase);
  assert.equal(git(primary, "status", "--porcelain", "--", ".sim/ledger.json"), "");

  const stackItems = loadQueue(primary).items;
  const q2Stack = stackItems.find((x) => x.id === "Q2")!;
  const q3Stack = stackItems.find((x) => x.id === "Q3")!;
  assert.equal(q2Stack.base_commit, stackBase);
  assert.equal(q3Stack.base_commit, q2Stack.tip_commit);
  assert.equal(q3Stack.tip_commit, git(primary, "rev-parse", "HEAD"));

  // Dismiss Q3 (now at HEAD): resets cleanly back to Q2's tip commit!
  const dropStack3 = await executeSimTool("record", { cwd: primary, id: "Q3", dismiss: true });
  assert.equal(Boolean(dropStack3.isError), false, dropStack3.text);
  assert.ok(dropStack3.text.includes(`reset to ${q2Stack.tip_commit!.slice(0, 7)}`), dropStack3.text);
  assert.equal(git(primary, "rev-parse", "HEAD"), q2Stack.tip_commit);
  assert.equal(fs.existsSync(path.join(primary, "stack-3.txt")), false);
  assert.equal(fs.existsSync(path.join(primary, "stack-2.txt")), true);

  // Clean up Q2 (promote as fixed)
  const keepStack2 = await executeSimTool("record", { cwd: primary, id: "Q2", promote: true, observed: "Kept stack-2", verdict: "fixed" });
  assert.equal(Boolean(keepStack2.isError), false, keepStack2.text);

  // 7. Rebase conflict on primary with stacked Q2 & Q3 -> record(continue: true) finishes rebase AND remaps Q2 & Q3!
  const confBase = git(primary, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(primary, "shared.txt"), "v2 from experiment\n", "utf8");
  git(primary, "add", "shared.txt");
  git(primary, "commit", "-q", "-m", "experiment edit shared");
  await executeSimTool("record", {
    cwd: primary,
    name: "Primary rebase conflict test",
    what: "Edited shared.txt to v2",
    base_commit: confBase,
  });
  fs.writeFileSync(path.join(primary, "shared.txt"), "v3 later change on same line\n", "utf8");
  git(primary, "add", "shared.txt");
  git(primary, "commit", "-q", "-m", "later edit on same line");
  // Q2 auto-chains base_commit from Q1's tip_commit
  await executeSimTool("record", {
    cwd: primary,
    name: "Stacked Q2 over conflict",
    what: "Edited shared.txt to v3",
  });
  fs.writeFileSync(path.join(primary, "after-conflict.txt"), "after\n", "utf8");
  git(primary, "add", "after-conflict.txt");
  git(primary, "commit", "-q", "-m", "commit after conflict");
  // Q3 auto-chains base_commit from Q2's tip_commit
  await executeSimTool("record", {
    cwd: primary,
    name: "Stacked Q3 over Q2",
    what: "Added after-conflict.txt",
  });

  const rebConf = await executeSimTool("record", {
    cwd: primary,
    id: "Q1",
    promote: true,
    observed: "Falsified after later edit",
    verdict: "falsified",
  });
  assert.equal(rebConf.isError, true);
  assert.match(rebConf.text, /rebase conflict while removing Q1/);
  assert.ok(rebConf.text.includes("shared.txt"));
  assert.equal(fs.existsSync(path.join(primary, ".sim", "queue.json")), true);

  // Re-running without continue while unfinished rebase exists reports unfinished rebase cleanly
  const midRebase = await executeSimTool("record", {
    cwd: primary,
    id: "Q1",
    promote: true,
    observed: "Still mid-rebase",
    verdict: "falsified",
  });
  assert.equal(midRebase.isError, true);
  assert.match(midRebase.text, /unfinished rebase/);

  // Agent resolves conflict and runs git add, then calls record(continue: true) — finishes rebase AND remaps Q2 & Q3!
  fs.writeFileSync(path.join(primary, "shared.txt"), "v3 without v2\n", "utf8");
  git(primary, "add", "shared.txt");

  const finishContinue = await executeSimTool("record", {
    cwd: primary,
    id: "Q1",
    continue: true,
  });
  assert.equal(Boolean(finishContinue.isError), false, finishContinue.text);
  assert.ok(finishContinue.text.includes("Promoted Q1 -> Created P7: attempt 1 falsified (reverted)"));
  assert.ok(finishContinue.text.includes("remapped Q2, Q3"), finishContinue.text);
  assert.ok(finishContinue.text.includes("git: committed .sim/ledger.json"), finishContinue.text);

  const remappedItems = loadQueue(primary).items;
  const q2Remapped = remappedItems.find((x) => x.id === "Q2")!;
  const q3Remapped = remappedItems.find((x) => x.id === "Q3")!;
  assert.equal(q2Remapped.base_commit, confBase);
  assert.equal(q3Remapped.base_commit, q2Remapped.tip_commit);
  assert.equal(q3Remapped.tip_commit, git(primary, "rev-parse", "HEAD~1"));
  assert.equal(git(primary, "log", "-1", "--format=%s"), "sim: promote Q1 -> P7A1 (falsified)");

  // Clean up Q2 and Q3, and verify archive + consolidate auto-commit .sim/ledger.json cleanly
  assert.equal(Boolean((await executeSimTool("record", { cwd: primary, id: "Q2", promote: true, observed: "ok", verdict: "fixed" })).isError), false);
  assert.equal(Boolean((await executeSimTool("record", { cwd: primary, id: "Q3", promote: true, observed: "ok", verdict: "fixed" })).isError), false);
  const archRes = await executeSimTool("archive", { cwd: primary, id: "P1", archived: true });
  assert.equal(Boolean(archRes.isError), false, archRes.text);
  assert.ok(archRes.text.includes("git: committed .sim/ledger.json"));
  const consRes = await executeSimTool("consolidate", { cwd: primary, sources: ["P2", "P3"], name: "Consolidated git tests" });
  assert.equal(Boolean(consRes.isError), false, consRes.text);
  assert.ok(consRes.text.includes("git: committed .sim/ledger.json"));
  assert.equal(git(primary, "status", "--porcelain"), "");

  // 8. record rejects merge commits inside base..tip with squash/rebase/cherry-pick instructions
  const wtMerge = path.join(base, "wt-merge-reject");
  git(primary, "worktree", "add", "-q", "-b", "feat/has-merge", wtMerge);
  fs.writeFileSync(path.join(wtMerge, "branch-work.txt"), "b\n", "utf8");
  git(wtMerge, "add", "branch-work.txt");
  git(wtMerge, "commit", "-q", "-m", "branch work");

  fs.writeFileSync(path.join(primary, "main-parallel.txt"), "m\n", "utf8");
  git(primary, "add", "main-parallel.txt");
  git(primary, "commit", "-q", "-m", "main parallel commit");

  // Merge main into wtMerge creating a merge commit in base..tip
  const primaryBranch = git(primary, "symbolic-ref", "--short", "HEAD");
  git(wtMerge, "-c", "commit.gpgsign=false", "merge", "--no-edit", primaryBranch);
  const badMergeQueue = await executeSimTool("record", {
    cwd: wtMerge,
    name: "Branch with merge commit",
    what: "Merged main into feature branch",
  });
  assert.equal(badMergeQueue.isError, true);
  assert.match(badMergeQueue.text, /contains merge commit\(s\)/);
  assert.match(badMergeQueue.text, /squash/);
  assert.match(badMergeQueue.text, /cherry-pick/);

  git(primary, "worktree", "remove", "--force", wtMerge);
  git(primary, "branch", "-D", "feat/has-merge");

  // 9. Partially-pushed range triggers MCP on_pushed guard; 1-step record stages Q# cleanly for on_pushed retry
  const bareOrigin = path.join(base, "origin.git");
  git(base, "init", "--bare", "-q", bareOrigin);
  git(primary, "remote", "add", "origin", bareOrigin);
  git(primary, "push", "-q", "-u", "origin", primaryBranch);

  // Push C1 to origin, then add unpushed C2 locally, and record 1-step with explicit C0..HEAD
  const c0 = git(primary, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(primary, "pushed-part.txt"), "c1\n", "utf8");
  git(primary, "add", "pushed-part.txt");
  git(primary, "commit", "-q", "-m", "feat: pushed part c1");
  git(primary, "push", "-q", "origin", primaryBranch);

  fs.writeFileSync(path.join(primary, "local-part.txt"), "c2\n", "utf8");
  git(primary, "add", "local-part.txt");
  git(primary, "commit", "-q", "-m", "feat: local part c2");
  const blockedPush = await executeSimTool("record", {
    cwd: primary,
    name: "Partially pushed experiment",
    what: "Two commits where first is already pushed",
    observed: "Failed checks",
    verdict: "falsified",
    base_commit: c0,
    promote: true,
  });
  assert.equal(blockedPush.isError, true);
  assert.match(blockedPush.text, /already pushed/);
  assert.match(blockedPush.text, /on_pushed: "revert"/);
  const qPartId = loadQueue(primary).items[0]!.id;

  // With on_pushed: "revert", non-rewriting revert commits cleanly and auto-commits ledger
  const revertedPush = await executeSimTool("record", { cwd: primary, id: qPartId, promote: true, on_pushed: "revert" });
  assert.equal(Boolean(revertedPush.isError), false, revertedPush.text);
  assert.ok(revertedPush.text.includes("non-rewriting revert commit"));
  assert.equal(fs.existsSync(path.join(primary, "pushed-part.txt")), false);
  assert.equal(fs.existsSync(path.join(primary, "local-part.txt")), false);

  // 10. Primary auto-base clamps at the newest unpushed SIM ledger auto-commit instead of sweeping prior promoted commits
  const simCommitBeforeC3 = git(primary, "rev-parse", "HEAD");
  assert.ok(git(primary, "log", "-1", "--format=%s").startsWith("sim: promote"));
  fs.writeFileSync(path.join(primary, "after-sim.txt"), "c3\n", "utf8");
  git(primary, "add", "after-sim.txt");
  git(primary, "commit", "-q", "-m", "feat: local commit after sim ledger commit");
  const qClamped = await executeSimTool("record", {
    cwd: primary,
    name: "Clamped primary range",
    what: "Commit after unpushed SIM ledger commit",
    observed: "Falsified experiment",
    verdict: "falsified",
  });
  assert.equal(Boolean(qClamped.isError), false, qClamped.text);
  const qClampedId = qClamped.text.match(/Queued (Q\d+)/)![1];
  const clampedItem = loadQueue(primary).items.find((x) => x.id === qClampedId)!;
  assert.equal(clampedItem.base_commit, simCommitBeforeC3, "primary auto-base must clamp at newest SIM-only commit");
  const dropClamped = await executeSimTool("record", { cwd: primary, id: qClampedId, promote: true });
  assert.equal(Boolean(dropClamped.isError), false, dropClamped.text);
  assert.equal(fs.existsSync(path.join(primary, "after-sim.txt")), false);
  // Prior SIM ledger commit survived intact
  assert.equal(git(primary, "rev-parse", "HEAD~1"), simCommitBeforeC3);

  // 11. Deleted linked worktree dir is pruned before branch deletion on dismiss/drop
  const wtGone = path.join(base, "wt-deleted-externally");
  git(primary, "worktree", "add", "-q", "-b", "feat/deleted-wt", wtGone);
  fs.writeFileSync(path.join(wtGone, "gone.txt"), "x\n", "utf8");
  git(wtGone, "add", "gone.txt");
  git(wtGone, "commit", "-q", "-m", "work in soon-deleted wt");
  const qGone = await executeSimTool("record", {
    cwd: wtGone,
    name: "Externally deleted worktree",
    what: "Committed before external dir deletion",
  });
  assert.equal(Boolean(qGone.isError), false, qGone.text);
  const qGoneId = qGone.text.match(/Queued (Q\d+)/)![1];
  fs.rmSync(wtGone, { recursive: true, force: true });
  const dismissGone = await executeSimTool("record", { cwd: primary, id: qGoneId, dismiss: true });
  assert.equal(Boolean(dismissGone.isError), false, dismissGone.text);
  assert.ok(dismissGone.text.includes("deleted branch feat/deleted-wt"));

  // 12. Multi-commit cherry-pick conflict rejects dismiss: true on continue and finishes sequencer/todo even after manual git commit
  const wtSeq = path.join(base, "wt-sequencer");
  git(primary, "worktree", "add", "-q", "-b", "feat/sequencer", wtSeq);
  fs.writeFileSync(path.join(wtSeq, "seq.txt"), "branch-1\n", "utf8");
  git(wtSeq, "add", "seq.txt");
  git(wtSeq, "commit", "-q", "-m", "seq commit 1");
  fs.writeFileSync(path.join(wtSeq, "seq2.txt"), "branch-2\n", "utf8");
  git(wtSeq, "add", "seq2.txt");
  git(wtSeq, "commit", "-q", "-m", "seq commit 2");

  fs.writeFileSync(path.join(primary, "seq.txt"), "primary-conflict\n", "utf8");
  git(primary, "add", "seq.txt");
  git(primary, "commit", "-q", "-m", "primary conflicting seq.txt");

  const qSeq = await executeSimTool("record", {
    cwd: wtSeq,
    name: "Multi-commit sequencer conflict",
    what: "Two commits where first conflicts",
    observed: "Resolved and landed both",
    verdict: "fixed",
  });
  assert.equal(Boolean(qSeq.isError), false, qSeq.text);
  const qSeqId = qSeq.text.match(/Queued (Q\d+)/)![1];

  const seqConflict = await executeSimTool("record", { cwd: primary, id: qSeqId, promote: true });
  assert.equal(seqConflict.isError, true);
  assert.match(seqConflict.text, /cherry-pick conflict/);

  // Cannot pass dismiss: true when continuing a cherry-pick conflict
  const badDismissCont = await executeSimTool("record", { cwd: primary, id: qSeqId, continue: true, dismiss: true });
  assert.equal(badDismissCont.isError, true);
  assert.match(badDismissCont.text, /cannot dismiss/);

  // Invalid verdict on continue fails BEFORE mutating git
  const badVerdictCont = await executeSimTool("record", { cwd: primary, id: qSeqId, continue: true, verdict: "bogus" });
  assert.equal(badVerdictCont.isError, true);
  assert.match(badVerdictCont.text, /'verdict' must be one of/);

  // User resolves commit 1 with `git commit` (clearing CHERRY_PICK_HEAD while leaving sequencer/todo)
  fs.writeFileSync(path.join(primary, "seq.txt"), "resolved-1\n", "utf8");
  git(primary, "add", "seq.txt");
  git(primary, "commit", "-q", "-m", "resolved seq commit 1");

  const contSeq = await executeSimTool("record", { cwd: primary, id: qSeqId, continue: true });
  assert.equal(Boolean(contSeq.isError), false, contSeq.text);
  assert.equal(fs.readFileSync(path.join(primary, "seq2.txt"), "utf8"), "branch-2\n", "commit 2 from sequencer/todo must be landed");
  assert.equal(fs.existsSync(wtSeq), false);
});
