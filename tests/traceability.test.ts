import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { executeFind } from "../src/app/query.js";
import { defaultConfig } from "../src/config.js";
import { SimError } from "../src/core/errors.js";
import { FIND_COMMIT_FILES_LIMIT, type CommitMetadata } from "../src/core/git.js";
import { createDshSimTools } from "../src/dsh.js";
import { consolidateProblems, find, logAttempt } from "../src/ledger/ops.js";
import { renderExpanded, renderFind, renderShow, renderSummary, SUMMARY_RULES } from "../src/ledger/render.js";
import { getProblem, loadLedger, newLedger, normalizeLedger, saveLedger } from "../src/ledger/store.js";
import { executeSimTool } from "../src/mcp.js";
import { assertOk, copyToyProject, gitAvailable, makeTempDir, rmDir, runCliSync, ts } from "./helpers.js";

function gitOk(cwd: string, args: string[]): string {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  return res.stdout.trim();
}

function commitFile(cwd: string, relPath: string, content: string, message: string): string {
  const abs = path.join(cwd, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
  gitOk(cwd, ["add", relPath]);
  gitOk(cwd, ["commit", "-q", "-m", message]);
  return gitOk(cwd, ["rev-parse", "HEAD"]).toLowerCase();
}

test("commits[] ledger persistence, backward compatibility, dedup, consolidate, and find search", (t) => {
  const dir = makeTempDir("sim-trace-ledger-");
  t.after(() => rmDir(dir));

  // Existing legacy ledger without commits loads cleanly and re-saves without emitting commits
  const legacyRaw = {
    version: 1,
    next_id: 2,
    problems: [
      {
        id: "P1",
        name: "Legacy entry without commits",
        updated_at: ts(0),
        attempts: [
          {
            attempt: 1,
            what: "Tried old fix",
            observed: "Worked",
            verdict: "fixed",
            timestamp: ts(0),
          },
        ],
      },
    ],
  };
  const loaded = normalizeLedger(legacyRaw);
  assert.equal(loaded.problems[0].attempts[0].commits, undefined);
  saveLedger(dir, loaded);
  const rawAfter = JSON.parse(fs.readFileSync(path.join(dir, ".sim", "ledger.json"), "utf8")) as {
    problems: Array<{ attempts: Array<Record<string, unknown>> }>;
  };
  assert.equal("commits" in rawAfter.problems[0].attempts[0], false);

  // logAttempt normalizes uppercase hex SHAs, deduplicates preserving order, omits empty commits, rejects invalid
  const ledger = newLedger();
  const shaA = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
  const shaB = "deadbeef0123456789abcdef0123456789abcdef";
  logAttempt(ledger, {
    name: "Cache invalidation race",
    what: "Serialized invalidation barrier",
    observed: "Race eliminated",
    verdict: "fixed",
    commits: [shaA.toUpperCase(), shaB, shaA],
    now: ts(1),
  });
  logAttempt(ledger, {
    name: "Separate bug without commits",
    what: "Tried empty commits",
    observed: "Reproduced",
    verdict: "partial",
    commits: [],
    now: ts(2),
  });
  assert.throws(
    () =>
      logAttempt(ledger, {
        name: "Invalid commit",
        what: "Bad hash",
        observed: "Failed",
        verdict: "falsified",
        commits: ["not-a-sha"],
      }),
    SimError,
  );

  saveLedger(dir, ledger);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, ".sim", "ledger.json"), "utf8")) as {
    problems: Array<{ attempts: Array<Record<string, unknown>> }>;
  };
  assert.deepEqual(saved.problems[0].attempts[0].commits, [shaA, shaB]);
  assert.equal("commits" in saved.problems[1].attempts[0], false);

  // find keyword search matches by short or full commit SHA
  const byShort = find(ledger, "deadbee");
  assert.equal(byShort.length, 1);
  assert.equal(byShort[0].problem.id, "P1");
  assert.equal(byShort[0].attempts.length, 1);

  // consolidateProblems preserves commits on merged attempts and omits on attempts without commits
  const merged = consolidateProblems(ledger, {
    sources: ["P1", "P2"],
    name: "Unified cache issues",
    now: ts(3),
  });
  assert.equal(merged.attempts.length, 2);
  assert.deepEqual(merged.attempts[0].commits, [shaA, shaB]);
  assert.equal("commits" in merged.attempts[1], false);
});

test("renderExpanded, renderSummary, renderFind, and renderShow format inline SHAs and fallback cleanly", () => {
  const ledger = newLedger();
  const c1 = "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const c2 = "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const c3 = "3333333ccccccccccccccccccccccccccccccccc";
  const c4 = "4444444ddddddddddddddddddddddddddddddddd";
  const c5 = "5555555eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

  logAttempt(ledger, {
    name: "Inline commit rendering",
    what: "No commit attempt",
    observed: "Baseline",
    verdict: "falsified",
    now: ts(0),
  });
  logAttempt(ledger, {
    pid: "P1",
    what: "Single commit fix",
    observed: "Passed",
    verdict: "fixed",
    commits: [c1],
    evidence: ["docs/bench.md"],
    now: ts(1),
  });
  logAttempt(ledger, {
    pid: "P1",
    what: "Many commit follow-up",
    observed: "Also passed",
    verdict: "fixed",
    commits: [c1, c2, c3, c4, c5],
    now: ts(2),
  });

  const p1 = getProblem(ledger, "P1");
  const expanded = renderExpanded(p1);
  assert.equal(expanded[1].includes("[@"), false);
  assert.ok(
    expanded[2].endsWith(" | observed: Passed [@1111111] [`docs/bench.md`]"),
    `unexpected A2 line: ${expanded[2]}`,
  );
  assert.ok(
    expanded[3].endsWith(" | observed: Also passed [@1111111, @2222222, @3333333, +2 more]"),
    `unexpected A3 line: ${expanded[3]}`,
  );

  // renderFind also appends compact inline SHAs
  const findText = renderFind(find(ledger, "Single"));
  assert.ok(findText.includes("Single commit fix [@1111111]"), findText);

  // SUMMARY_RULES guides agents to use inline SHAs and commits on backfill
  const rulesText = SUMMARY_RULES.join("\n");
  assert.ok(rulesText.includes("[@abc1234]") && rulesText.includes("git show <sha>"));
  assert.ok(rulesText.includes("`commits`") && rulesText.includes("`backfill: true`"));

  // HTML markers in hand-edited commits are escaped safely in renderSummary
  const hacked = normalizeLedger({
    version: 1,
    next_id: 2,
    problems: [
      {
        id: "P1",
        name: "Escaping test",
        updated_at: ts(0),
        attempts: [
          {
            attempt: 1,
            what: "Check",
            observed: "Ok",
            verdict: "fixed",
            commits: ["<!--SIM"],
            timestamp: ts(0),
          },
        ],
      },
    ],
  });
  const cfg = defaultConfig();
  cfg.tools_dir = "";
  const summary = renderSummary(hacked, cfg);
  assert.equal(summary.includes("<!--"), false);
  assert.equal(summary.includes("-->"), false);

  // renderShow without commitMetadata falls back cleanly to plain SHAs
  const plainShow = renderShow(ledger, p1);
  assert.ok(plainShow.includes(`     commits: ${c1}\n`), plainShow);
  assert.ok(plainShow.includes(`     commits: ${c1}, ${c2}, ${c3}, ${c4}, ${c5}\n`), plainShow);

  // renderShow with commitMetadata enriches present commits, caps changed files, and falls back per-SHA
  const manyFiles = Array.from({ length: FIND_COMMIT_FILES_LIMIT + 3 }, (_, idx) => `M src/f${idx}.ts`);
  const metaMap = new Map<string, CommitMetadata>([
    [
      c1,
      {
        sha: c1,
        shortSha: "1111111",
        date: "2026-12-01",
        subject: "fix: serialize barrier",
        files: manyFiles,
      },
    ],
  ]);
  const enrichedShow = renderShow(ledger, p1, { commitMetadata: metaMap });
  assert.ok(
    enrichedShow.includes(
      `       - 1111111 2026-12-01 fix: serialize barrier | files: ${manyFiles.slice(0, FIND_COMMIT_FILES_LIMIT).join(", ")}, +3 more\n`,
    ),
    enrichedShow,
  );
  // c2 wasn't in metaMap so it falls back to plain SHA while c1 is enriched
  assert.ok(enrichedShow.includes(`       - ${c2}\n`), enrichedShow);
});

test("queue backfill commits validation, soft warning in Git repos, and non-Git fallback", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }

  const repo = makeTempDir("sim-trace-backfill-");
  t.after(() => rmDir(repo));
  copyToyProject(repo, true);

  assert.equal(Boolean((await executeSimTool("init", { cwd: repo })).isError), false);
  gitOk(repo, ["add", "."]);
  gitOk(repo, ["commit", "-q", "-m", "initial commit"]);
  const c1 = commitFile(repo, "src/old_parser.ts", "export const v = 1;\n", "fix: clamp negative clock skew");
  const c2 = commitFile(repo, "src/old_parser.ts", "export const v = 2;\n", "fix: handle leap second");

  // 1. Backfill inside Git repo with short SHA + duplicate + HEAD resolves to canonical full SHAs without warning
  const qGood = await executeSimTool("queue", {
    cwd: repo,
    name: "Clock skew loop",
    what: "Clamped negative clock skew",
    observed: "Loop stopped",
    verdict: "fixed",
    backfill: true,
    commits: [c1.slice(0, 7), c1, "HEAD"],
    timestamp: "2026-11-01T10:00:00Z",
  });
  assert.equal(Boolean(qGood.isError), false, qGood.text);
  assert.equal(qGood.text.includes("warning:"), false, qGood.text);
  const pGood = await executeSimTool("promote", { cwd: repo, id: "Q1" });
  assert.equal(Boolean(pGood.isError), false, pGood.text);

  const led1 = loadLedger(repo);
  assert.deepEqual(led1.problems[0].attempts[0].commits, [c1, c2]);

  // 2. Invalid commit ref inside Git repo fails cleanly
  const qBad = await executeSimTool("queue", {
    cwd: repo,
    name: "Bad ref",
    what: "Invalid commit",
    observed: "Should fail",
    verdict: "fixed",
    backfill: true,
    commits: ["deadbeefdeadbeefdeadbeef"],
  });
  assert.equal(qBad.isError, true);
  assert.match(qBad.text, /invalid commits/i);

  // 3. Backfill omitting both commits and evidence inside Git repo emits a soft non-fatal warning
  const qWarn = await executeSimTool("queue", {
    cwd: repo,
    name: "Historical without refs",
    what: "Noted old outage",
    observed: "Mitigated manually",
    verdict: "partial",
    backfill: true,
  });
  assert.equal(Boolean(qWarn.isError), false, qWarn.text);
  assert.ok(qWarn.text.includes("Queued Q1"), qWarn.text);
  assert.ok(qWarn.text.includes("warning: backfill entry inside a Git repo omits both 'commits' and 'evidence'"), qWarn.text);
  assert.equal(Boolean((await executeSimTool("promote", { cwd: repo, id: "Q1", dismiss: true })).isError), false);

  // 4. Backfill with evidence (no commits) emits no warning
  const qEv = await executeSimTool("queue", {
    cwd: repo,
    name: "Benchmark evidence only",
    what: "Captured flamegraph",
    observed: "Hotspot in decoder",
    verdict: "partial",
    backfill: true,
    evidence: ["docs/flamegraph.svg"],
  });
  assert.equal(Boolean(qEv.isError), false, qEv.text);
  assert.equal(qEv.text.includes("warning:"), false, qEv.text);
  assert.equal(Boolean((await executeSimTool("promote", { cwd: repo, id: "Q1", dismiss: true })).isError), false);

  // 5. CLI --commits flag works (comma-separated and space-separated)
  const cliQ = assertOk(
    runCliSync(repo, [
      "queue",
      "--id",
      "P1",
      "--what",
      "CLI backfill entry",
      "--observed",
      "Verified via CLI",
      "--verdict",
      "fixed",
      "--backfill",
      "--commits",
      `${c2.slice(0, 7)},${c1.slice(0, 7)}`,
    ]),
  );
  assert.ok(cliQ.stdout.includes("Queued Q1"), cliQ.stdout);
  assert.equal(cliQ.stderr.includes("warning:"), false, cliQ.stderr);
  assertOk(runCliSync(repo, ["promote", "Q1"]));
  const led2 = loadLedger(repo);
  assert.deepEqual(led2.problems[0].attempts[1].commits, [c2, c1]);

  // 6. Non-Git directory: no backfill warning, hex commits accepted, find falls back to plain SHAs
  const nonGit = makeTempDir("sim-trace-nongit-");
  t.after(() => rmDir(nonGit));
  copyToyProject(nonGit, false);
  assert.equal(Boolean((await executeSimTool("init", { cwd: nonGit })).isError), false);

  const ngWarnCheck = await executeSimTool("queue", {
    cwd: nonGit,
    name: "Non-git backfill",
    what: "No git repo here",
    observed: "Recorded",
    verdict: "fixed",
    backfill: true,
  });
  assert.equal(Boolean(ngWarnCheck.isError), false, ngWarnCheck.text);
  assert.equal(ngWarnCheck.text.includes("warning:"), false, ngWarnCheck.text);
  assert.equal(Boolean((await executeSimTool("promote", { cwd: nonGit, id: "Q1" })).isError), false);

  const hexSha = "abcdef0123456789abcdef0123456789abcdef01";
  const ngCommit = await executeSimTool("queue", {
    cwd: nonGit,
    name: "Non-git with hex SHA",
    what: "External commit reference",
    observed: "Recorded",
    verdict: "fixed",
    backfill: true,
    commits: [hexSha],
  });
  assert.equal(Boolean(ngCommit.isError), false, ngCommit.text);
  assert.equal(Boolean((await executeSimTool("promote", { cwd: nonGit, id: "Q1" })).isError), false);

  const ngFind = executeFind({ simRoot: nonGit, ids: ["P2"] });
  assert.ok(ngFind.text.includes(`     commits: ${hexSha}\n`), ngFind.text);

  // DSH sim_queue exposes commits in schema and accepts it cleanly
  const dshTools = createDshSimTools();
  const simQueue = dshTools.find((tool) => tool.name === "sim_queue");
  assert.ok(simQueue);
  assert.deepEqual(simQueue.parameters.properties?.commits?.type, "array");
  assert.equal(simQueue.parameters.properties?.commits?.items?.type, "string");
});

test("live promote auto-captures landed primary commit SHAs (direct, linked cherry-pick, --continue) and omits dropped reverts", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }

  const base = makeTempDir("sim-trace-promote-");
  t.after(() => rmDir(base));
  const primary = path.join(base, "primary");
  fs.mkdirSync(primary, { recursive: true });
  copyToyProject(primary, true);

  assert.equal(Boolean((await executeSimTool("init", { cwd: primary })).isError), false);
  gitOk(primary, ["add", "."]);
  gitOk(primary, ["commit", "-q", "-m", "init with tracked sim"]);

  // 1. Direct primary commit -> non-reverted promote captures exact primary SHA (not the ledger auto-commit)
  const directSha = commitFile(primary, "src/core.ts", "export const ok = true;\n", "fix: guard null pointer");
  const q1 = await executeSimTool("queue", {
    cwd: primary,
    name: "Null pointer crash",
    what: "Added null guard",
    observed: "Crash fixed",
    verdict: "fixed",
  });
  assert.equal(Boolean(q1.isError), false, q1.text);
  const p1 = await executeSimTool("promote", { cwd: primary, id: "Q1" });
  assert.equal(Boolean(p1.isError), false, p1.text);

  const ledgerAfterDirect = loadLedger(primary);
  assert.deepEqual(ledgerAfterDirect.problems[0].attempts[0].commits, [directSha]);
  const headAfterAutoCommit = gitOk(primary, ["rev-parse", "HEAD"]).toLowerCase();
  assert.notEqual(headAfterAutoCommit, directSha, "tracked mode auto-commits .sim/ledger.json separately");

  // 2. Reverted primary promote (falsified default reverted=true) drops local commit and omits attempt.commits
  commitFile(primary, "src/core.ts", "export const ok = false;\n", "experiment: broken tweak");
  const q2 = await executeSimTool("queue", {
    cwd: primary,
    id: "P1",
    what: "Tried broken tweak",
    observed: "Broke unit test",
    verdict: "falsified",
  });
  assert.equal(Boolean(q2.isError), false, q2.text);
  const p2 = await executeSimTool("promote", { cwd: primary, id: "Q1" });
  assert.equal(Boolean(p2.isError), false, p2.text);
  const ledgerAfterDrop = loadLedger(primary);
  assert.equal(ledgerAfterDrop.problems[0].attempts[1].reverted, true);
  assert.equal(ledgerAfterDrop.problems[0].attempts[1].commits, undefined);

  // 3. Linked worktree multi-commit cherry-pick records the NEW landed primary SHAs, not deleted branch SHAs
  const wt1 = path.join(base, "wt-clean");
  gitOk(primary, ["worktree", "add", "-q", "-b", "feat/clean-fix", wt1]);
  const wtSha1 = commitFile(wt1, "src/feature.ts", "export const step = 1;\n", "feat: add step 1");
  const wtSha2 = commitFile(wt1, "src/feature.ts", "export const step = 2;\n", "feat: add step 2");
  // Advance primary so cherry-pick produces brand-new primary SHAs distinct from wtSha1/wtSha2
  commitFile(primary, "src/unrelated.ts", "export const u = 1;\n", "chore: unrelated primary change");
  const primaryHeadBeforePick = gitOk(primary, ["rev-parse", "HEAD"]).toLowerCase();

  const q3 = await executeSimTool("queue", {
    cwd: wt1,
    name: "Linked worktree feature",
    what: "Implemented two-step fix in linked worktree",
    observed: "All checks passed",
    verdict: "fixed",
  });
  assert.equal(Boolean(q3.isError), false, q3.text);
  const p3 = await executeSimTool("promote", { cwd: primary, id: "Q1" });
  assert.equal(Boolean(p3.isError), false, p3.text);

  const ledgerAfterPick = loadLedger(primary);
  const pickedCommits = ledgerAfterPick.problems[1].attempts[0].commits ?? [];
  assert.equal(pickedCommits.length, 2, `expected 2 landed primary SHAs, got ${JSON.stringify(pickedCommits)}`);
  assert.notEqual(pickedCommits[0], wtSha1, "must record landed primary SHA, not deleted branch SHA");
  assert.notEqual(pickedCommits[1], wtSha2, "must record landed primary SHA, not deleted branch SHA");
  // Verify the recorded SHAs are real ancestors on primary right after primaryHeadBeforePick
  const primaryRange = gitOk(primary, ["rev-list", "--reverse", `${primaryHeadBeforePick}..HEAD~1`]).split(/\r?\n/);
  assert.deepEqual(pickedCommits, primaryRange.map((s) => s.toLowerCase()));

  // 4. Cherry-pick conflict -> resolve -> promote --continue records exact landed primary SHA
  const wtConflict = path.join(base, "wt-conflict");
  gitOk(primary, ["worktree", "add", "-q", "-b", "feat/conflict", wtConflict]);
  commitFile(wtConflict, "src/core.ts", "export const ok = 'from-branch';\n", "fix: branch change on core");
  commitFile(primary, "src/core.ts", "export const ok = 'from-primary';\n", "fix: primary change on core");
  const primaryHeadBeforeConflict = gitOk(primary, ["rev-parse", "HEAD"]).toLowerCase();

  const q4 = await executeSimTool("queue", {
    cwd: wtConflict,
    name: "Conflicting fix",
    what: "Updated core.ts on branch",
    observed: "Verified on branch",
    verdict: "fixed",
  });
  assert.equal(Boolean(q4.isError), false, q4.text);
  const p4Conflict = await executeSimTool("promote", { cwd: primary, id: "Q1" });
  assert.equal(p4Conflict.isError, true);
  assert.match(p4Conflict.text, /cherry-pick conflict/);

  // Resolve conflict and continue
  fs.writeFileSync(path.join(primary, "src/core.ts"), "export const ok = 'merged';\n", "utf8");
  gitOk(primary, ["add", "src/core.ts"]);
  const p4Continue = await executeSimTool("promote", { cwd: primary, id: "Q1", continue: true });
  assert.equal(Boolean(p4Continue.isError), false, p4Continue.text);

  const ledgerAfterContinue = loadLedger(primary);
  const continueCommits = ledgerAfterContinue.problems[2].attempts[0].commits ?? [];
  assert.equal(continueCommits.length, 1);
  const expectedContinueSha = gitOk(primary, ["rev-list", "--reverse", `${primaryHeadBeforeConflict}..HEAD~1`]).toLowerCase();
  assert.deepEqual(continueCommits, [expectedContinueSha]);

  // 5. Backfilled falsified entry with explicit historical commit preserves its commit SHA
  const q5 = await executeSimTool("queue", {
    cwd: primary,
    id: "P1",
    what: "Historical failed attempt that was committed",
    observed: "Later reverted in history",
    verdict: "falsified",
    backfill: true,
    commits: [directSha.slice(0, 7)],
  });
  assert.equal(Boolean(q5.isError), false, q5.text);
  const p5 = await executeSimTool("promote", { cwd: primary, id: "Q1" });
  assert.equal(Boolean(p5.isError), false, p5.text);
  const ledgerFinal = loadLedger(primary);
  assert.deepEqual(ledgerFinal.problems[0].attempts[2].commits, [directSha]);
});

test("live summary inline SHAs and find --id Git enrichment show pre-rename paths and handle missing SHAs", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }

  const repo = makeTempDir("sim-trace-enrich-");
  t.after(() => rmDir(repo));
  copyToyProject(repo, true);

  assert.equal(Boolean((await executeSimTool("init", { cwd: repo })).isError), false);
  gitOk(repo, ["add", "."]);
  gitOk(repo, ["commit", "-q", "-m", "init"]);

  // Commit 1: modify file under its original pre-rename path
  const fixSha = commitFile(repo, "src/legacy_token.ts", "export function clamp(x: number) { return Math.max(0, x); }\n", "fix: clamp negative token skew");

  // Commit 2: later rename the file via git mv
  fs.mkdirSync(path.join(repo, "src/auth"), { recursive: true });
  gitOk(repo, ["mv", "src/legacy_token.ts", "src/auth/token_manager.ts"]);
  gitOk(repo, ["commit", "-q", "-m", "refactor: move legacy_token to auth/token_manager"]);
  const renameSha = gitOk(repo, ["rev-parse", "HEAD"]).toLowerCase();

  // Backfill P1 pointing to fixSha and renameSha
  assert.equal(
    Boolean(
      (
        await executeSimTool("queue", {
          cwd: repo,
          name: "Token refresh skew bug",
          what: "Clamped negative skew before expiry calculation",
          observed: "Refresh loop eliminated",
          verdict: "fixed",
          backfill: true,
          commits: [fixSha],
        })
      ).isError,
    ),
    false,
  );
  assert.equal(Boolean((await executeSimTool("promote", { cwd: repo, id: "Q1" })).isError), false);

  assert.equal(
    Boolean(
      (
        await executeSimTool("queue", {
          cwd: repo,
          id: "P1",
          what: "Moved module to auth directory",
          observed: "Tests still green",
          verdict: "fixed",
          backfill: true,
          commits: [renameSha],
        })
      ).isError,
    ),
    false,
  );
  assert.equal(Boolean((await executeSimTool("promote", { cwd: repo, id: "Q1" })).isError), false);

  // 1. summary shows inline short SHAs directly so agent can jump straight to git show
  const summaryRes = await executeSimTool("summary", { cwd: repo });
  assert.equal(Boolean(summaryRes.isError), false, summaryRes.text);
  assert.ok(summaryRes.text.includes(`[@${fixSha.slice(0, 7)}]`), summaryRes.text);
  assert.ok(summaryRes.text.includes(`[@${renameSha.slice(0, 7)}]`), summaryRes.text);

  // 2. find --id P1 enriches both commits with date, subject, and exact pre-rename / rename file lists
  const findRes = await executeSimTool("find", { cwd: repo, id: "P1" });
  assert.equal(Boolean(findRes.isError), false, findRes.text);
  assert.match(
    findRes.text,
    new RegExp(`${fixSha.slice(0, 7)} \\d{4}-\\d{2}-\\d{2} fix: clamp negative token skew \\| files: A src/legacy_token\\.ts`),
  );
  assert.match(
    findRes.text,
    new RegExp(
      `${renameSha.slice(0, 7)} \\d{4}-\\d{2}-\\d{2} refactor: move legacy_token to auth/token_manager \\| files: R src/legacy_token\\.ts -> src/auth/token_manager\\.ts`,
    ),
  );

  // 3. CLI find --id P1 --json still returns raw Problem JSON with full 40-char commits[]
  const jsonRes = assertOk(runCliSync(repo, ["find", "--id", "P1", "--json"]));
  const parsed = JSON.parse(jsonRes.stdout) as { attempts: Array<{ commits?: string[] }> };
  assert.deepEqual(parsed.attempts[0].commits, [fixSha]);
  assert.deepEqual(parsed.attempts[1].commits, [renameSha]);

  // 4. Gracefully fall back to plain SHA if one stored SHA is missing locally (e.g. shallow clone)
  const led = loadLedger(repo);
  const missingSha = "ffffffffffffffffffffffffffffffffffffffff";
  led.problems[0].attempts[0].commits = [fixSha, missingSha];
  saveLedger(repo, led);

  const partialRes = await executeSimTool("find", { cwd: repo, id: "P1" });
  assert.equal(Boolean(partialRes.isError), false, partialRes.text);
  assert.ok(partialRes.text.includes("fix: clamp negative token skew | files: A src/legacy_token.ts"), partialRes.text);
  assert.ok(partialRes.text.includes(`       - ${missingSha}`), partialRes.text);
});
