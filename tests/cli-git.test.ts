import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { assertOk, copyToyProject, gitAvailable, makeTempDir, rmDir, runCliSync } from "./helpers.js";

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
  assert.equal(runCliSync(p, ["queue", "--name", "Old", "--what", "Old"]).status, 2);
  assert.equal(runCliSync(p, ["promote", "Q1"]).status, 2);

  // Stage Q1 awaiting feedback and Q2 with local verdict via `sim record`
  const q1 = assertOk(
    runCliSync(p, [
      "record",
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
      "record",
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

  // Bare `sim record Q1` without action fails; promoting Q1 without observed/verdict fails; supplying them promotes Q1 into P1
  assert.equal(runCliSync(p, ["record", "Q1"]).status, 2);
  assert.equal(runCliSync(p, ["record", "Q1", "--promote"]).status, 2);
  const promo1 = assertOk(
    runCliSync(p, ["record", "Q1", "--promote", "--observed", "Confirmed in RTX repo onboarding", "--verdict", "fixed"]),
  );
  assert.ok(promo1.stdout.includes("Promoted Q1 -> Created P1: attempt 1 fixed"));

  // Dismissing Q2 cleans up .sim/queue.json and never writes to ledger
  const dismissed = assertOk(runCliSync(p, ["record", "Q2", "--dismiss"]));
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
    "record",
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
      "record",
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
    "record",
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
    "record",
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

  // --backfill cannot combine with --base-commit / --tip-commit
  const badBackfill = runCliSync(p, [
    "record",
    "--name",
    "Bad backfill",
    "--what",
    "Invalid combo",
    "--backfill",
    "--base-commit",
    c1,
  ]);
  assert.equal(badBackfill.status, 2);
  assert.match(badBackfill.stderr, /cannot combine 'backfill'/);

  // sim record --backfill skips git provenance and --promote records + auto-commits .sim/ledger.json without touching step1/step2
  assertOk(
    runCliSync(p, [
      "record",
      "--name",
      "Historical backfill",
      "--what",
      "Past experiment from before SIM",
      "--observed",
      "Kept as-is",
      "--verdict",
      "falsified",
      "--backfill",
    ]),
  );
  const q2Json = JSON.parse(assertOk(runCliSync(p, ["find", "--id", "Q2", "--json"])).stdout);
  assert.equal(q2Json.base_commit, undefined);
  assert.equal(q2Json.tip_commit, undefined);
  assert.equal(q2Json.worktree, undefined);
  assert.equal(q2Json.branch, undefined);

  const promoBackfill = assertOk(runCliSync(p, ["record", "Q2", "--promote"]));
  assert.ok(promoBackfill.stdout.includes("Promoted Q2 -> Created P1: attempt 1 falsified (reverted)"));
  assert.ok(promoBackfill.stdout.includes("git: committed .sim/ledger.json"), promoBackfill.stdout);
  assert.equal(fs.existsSync(path.join(p, "step1.txt")), true);
  assert.equal(fs.existsSync(path.join(p, "step2.txt")), true);

  // sim record Q1 --dismiss removes Q1's multi-commit range (rebasing the auto-committed .sim/ledger.json cleanly onto c1)
  const dismissedGit = assertOk(runCliSync(p, ["record", "Q1", "--dismiss"]));
  assert.ok(dismissedGit.stdout.includes("Dismissed Q1"));
  assert.ok(dismissedGit.stdout.includes(`git: removed ${c1.slice(0, 7)}..${c3.slice(0, 7)}`), dismissedGit.stdout);
  assert.equal(fs.existsSync(path.join(p, "step1.txt")), false);
  assert.equal(fs.existsSync(path.join(p, "step2.txt")), false);
  assert.equal(git("rev-parse", "HEAD~1"), c1);
  assert.ok(assertOk(runCliSync(p, ["summary"])).stdout.includes("Historical backfill"));

  // CLI --continue fails cleanly when combined with --on-pushed
  assert.equal(runCliSync(p, ["record", "Q1", "--continue", "--on-pushed", "revert"]).status, 2);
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
      "record",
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
  const pA = assertOk(runCliSync(primary, ["record", "Q1", "--promote"]));
  assert.ok(pA.stdout.includes("git: cherry-picked "));
  assert.ok(pA.stdout.includes(`git: removed worktree ${wtA}`));
  assert.ok(pA.stdout.includes("git: deleted branch feat/a"));
  assert.ok(pA.stdout.includes("git: committed .sim/ledger.json"));
  assert.equal(git(primary, "status", "--porcelain"), "");
  assert.equal(fs.existsSync(path.join(primary, "a1.js")), true);
  assert.equal(fs.existsSync(path.join(primary, "a2.js")), true);
  assert.equal(fs.existsSync(wtA), false);

  // 2. Cherry-pick conflict -> manual abort detection on --continue -> re-run -> resolve + sim record Q1 --continue
  const wtB = path.join(root, "wt-b");
  git(primary, "worktree", "add", "-q", "-b", "feat/b", wtB);
  fs.writeFileSync(path.join(wtB, "app.js"), "export const version = 2;\n", "utf8");
  git(wtB, "add", "app.js");
  git(wtB, "commit", "-q", "-m", "feat: bump version to 2");

  fs.writeFileSync(path.join(primary, "app.js"), "export const version = 1.5;\n", "utf8");
  git(primary, "add", "app.js");
  git(primary, "commit", "-q", "-m", "fix: bump version to 1.5");

  assertOk(runCliSync(wtB, ["record", "--name", "Version bump", "--what", "Bumped version to 2"]));
  const confB1 = runCliSync(primary, [
    "record",
    "Q1",
    "--promote",
    "--observed",
    "Resolved conflict",
    "--verdict",
    "fixed",
  ]);
  assert.equal(confB1.status, 2);
  assert.match(confB1.stderr, /cherry-pick conflict while landing Q1/);

  // Simulate manual abort: --continue detects abort and clears pending_git_op cleanly
  git(primary, "cherry-pick", "--abort");
  const abortedCont = runCliSync(primary, ["record", "Q1", "--continue"]);
  assert.equal(abortedCont.status, 2);
  assert.match(abortedCont.stderr, /appears to have been aborted/);

  // Re-run record Q1 --promote -> hits conflict again -> resolve + git add -> sim record Q1 --continue succeeds!
  const confB2 = runCliSync(primary, [
    "record",
    "Q1",
    "--promote",
    "--observed",
    "Resolved conflict",
    "--verdict",
    "fixed",
  ]);
  assert.equal(confB2.status, 2);
  fs.writeFileSync(path.join(primary, "app.js"), "export const version = 2.5;\n", "utf8");
  git(primary, "add", "app.js");
  const contB = assertOk(runCliSync(primary, ["record", "Q1", "--continue"]));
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
      "record",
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
      "record",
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
  assertOk(runCliSync(primary, ["record", "Q2", "--promote"]));
  assert.equal(fs.existsSync(path.join(primary, "good.js")), true);
  assert.equal(fs.existsSync(path.join(primary, "bad.js")), false);
  assert.equal(fs.existsSync(wtC), true);

  assertOk(runCliSync(primary, ["record", "Q1", "--promote"]));
  assert.equal(fs.existsSync(path.join(primary, "bad.js")), false);
  assert.equal(fs.existsSync(wtC), false);

  // 4. Primary stacked rebase conflict -> --continue -> remap Q2 & Q3 -> reset Q3 at HEAD -> promote Q2
  const dBase = git(primary, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(primary, "app.js"), "export const version = 3;\n", "utf8");
  git(primary, "add", "app.js");
  git(primary, "commit", "-q", "-m", "exp: stack Q1");
  assertOk(runCliSync(primary, ["record", "--name", "Stack Q1", "--what", "v3", "--base-commit", dBase]));

  fs.writeFileSync(path.join(primary, "app.js"), "export const version = 4;\n", "utf8");
  git(primary, "add", "app.js");
  git(primary, "commit", "-q", "-m", "feat: stack Q2");
  assertOk(runCliSync(primary, ["record", "--name", "Stack Q2", "--what", "v4"]));

  fs.writeFileSync(path.join(primary, "stack3.js"), "export const s3 = 3;\n", "utf8");
  git(primary, "add", "stack3.js");
  git(primary, "commit", "-q", "-m", "exp: stack Q3");
  assertOk(runCliSync(primary, ["record", "--name", "Stack Q3", "--what", "s3"]));

  const rebConf = runCliSync(primary, ["record", "Q1", "--dismiss"]);
  assert.equal(rebConf.status, 2);
  assert.match(rebConf.stderr, /rebase conflict while removing Q1/);

  fs.writeFileSync(path.join(primary, "app.js"), "export const version = 4; // clean\n", "utf8");
  git(primary, "add", "app.js");
  const contD = assertOk(runCliSync(primary, ["record", "Q1", "--continue"]));
  assert.ok(contD.stdout.includes("remapped Q2, Q3"));

  const qD2 = JSON.parse(assertOk(runCliSync(primary, ["find", "--id", "Q2", "--json"])).stdout);
  assert.equal(qD2.base_commit, dBase);

  assertOk(runCliSync(primary, ["record", "Q3", "--dismiss"]));
  assert.equal(git(primary, "rev-parse", "HEAD"), qD2.tip_commit);
  assert.equal(fs.existsSync(path.join(primary, "stack3.js")), false);
  assertOk(runCliSync(primary, ["record", "Q2", "--promote", "--observed", "Kept v4", "--verdict", "fixed"]));

  // 5. Merge-commit rejection at `sim record`
  const wtE = path.join(root, "wt-e");
  git(primary, "worktree", "add", "-q", "-b", "feat/e", wtE);
  fs.writeFileSync(path.join(wtE, "branch.js"), "1\n", "utf8");
  git(wtE, "add", "branch.js");
  git(wtE, "commit", "-q", "-m", "branch work");

  fs.writeFileSync(path.join(primary, "main-work.js"), "2\n", "utf8");
  git(primary, "add", "main-work.js");
  git(primary, "commit", "-q", "-m", "main work");

  git(wtE, "merge", "--no-edit", "main");
  const badMerge = runCliSync(wtE, ["record", "--name", "Merge branch", "--what", "Has merge commit"]);
  assert.equal(badMerge.status, 2);
  assert.match(badMerge.stderr, /contains merge commit\(s\)/);
  git(primary, "worktree", "remove", "--force", wtE);
  git(primary, "branch", "-D", "feat/e");

  // 6. Published-upstream guard: stops with progressive instructions, then supports --on-pushed revert and --on-pushed rewrite
  fs.writeFileSync(path.join(primary, "pushed-revert.js"), "export const pr = 1;\n", "utf8");
  git(primary, "add", "pushed-revert.js");
  git(primary, "commit", "-q", "-m", "exp: pushed revert candidate");
  git(primary, "push", "-q", "origin", "main");

  assertOk(runCliSync(primary, ["record", "--name", "Pushed revert", "--what", "Already on origin/main"]));
  const blockedPush = runCliSync(primary, ["record", "Q1", "--dismiss"]);
  assert.equal(blockedPush.status, 2);
  assert.match(blockedPush.stderr, /already pushed to origin\/main/);
  assert.match(blockedPush.stderr, /--on-pushed revert/);
  assert.match(blockedPush.stderr, /--on-pushed rewrite/);

  const revertedPush = assertOk(runCliSync(primary, ["record", "Q1", "--dismiss", "--on-pushed", "revert"]));
  assert.ok(revertedPush.stdout.includes("non-rewriting revert commit"), revertedPush.stdout);
  assert.equal(fs.existsSync(path.join(primary, "pushed-revert.js")), false);
  assert.ok(git(primary, "log", "--format=%s").includes("exp: pushed revert candidate"));

  fs.writeFileSync(path.join(primary, "pushed-rewrite.js"), "export const pw = 1;\n", "utf8");
  git(primary, "add", "pushed-rewrite.js");
  git(primary, "commit", "-q", "-m", "exp: pushed rewrite candidate");
  git(primary, "push", "-q", "origin", "main");

  assertOk(runCliSync(primary, ["record", "--name", "Pushed rewrite", "--what", "Solo force-reset candidate"]));
  const rewrittenPush = assertOk(runCliSync(primary, ["record", "Q1", "--dismiss", "--on-pushed", "rewrite"]));
  assert.ok(rewrittenPush.stdout.includes("git: removed "), rewrittenPush.stdout);
  assert.equal(fs.existsSync(path.join(primary, "pushed-rewrite.js")), false);
  assert.equal(git(primary, "log", "--format=%s").includes("exp: pushed rewrite candidate"), false);

  assert.equal(git(primary, "status", "--porcelain"), "");
  assert.equal(fs.existsSync(path.join(primary, ".sim", "queue.json")), false);
  const sum = assertOk(runCliSync(primary, ["summary", "--include-queue"])).stdout;
  for (const id of ["P1", "P2", "P3", "P4", "P5"]) {
    assert.ok(sum.includes(`**${id}**`), `missing ${id} in summary`);
  }
});
