import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { SimError } from "../core/errors.js";
import { realpathSafe } from "../core/fs.js";
import { COMMIT_HASH_RE, detectGitWorktree, runGit, runGitReadOnly } from "../core/git.js";
import type { ProposalBatch, ProposalSlot } from "../proposals.js";
import { sanitizeDirSegment } from "../proposals.js";
import { queueIdNum, type QueueItem } from "../queue.js";
import { dirtyNonSimFiles } from "./worktree-helpers.js";

export interface PrepareProposalWorktreesOptions {
  simRoot: string;
  callingDir: string;
  batchId: string;
  count: number;
  baseDir?: string;
  projectName: string;
}

export interface PrepareProposalWorktreesResult {
  baseCommit: string;
  parentDir: string;
  slots: ProposalSlot[];
}

export interface ProposalSlotCandidate {
  id: string;
  what: string;
  predicted?: string;
  files: string[];
  verdict?: string;
  base_commit?: string;
  tip_commit?: string;
  diff_stat: string;
}

export interface ProposalSlotStatus {
  index: number;
  branch: string;
  worktree: string;
  exists: boolean;
  branch_exists: boolean;
  clean: boolean;
  commits_ahead: number;
  has_merges: boolean;
  symlinked_node_modules: boolean;
  head_commit?: string;
  queue_ids: string[];
  queue_states: string[];
  candidates: ProposalSlotCandidate[];
  ready: boolean;
  issues: string[];
}

export interface ProposalBatchStatus {
  id: string;
  base_commit: string;
  created_at: string;
  goal: string;
  baseline?: string;
  eval_cmd?: string;
  setup_cmd?: string;
  slots: ProposalSlotStatus[];
}

export interface RemoveProposalSlotResult {
  removedWorktree: boolean;
  removedBranch: boolean;
  notes: string[];
}

export function requirePrimaryGitWorktree(callingDir: string, actionLabel: string): {
  primaryTop: string;
  primaryBranch?: string;
} {
  const wt = detectGitWorktree(callingDir);
  if (!wt) {
    throw new SimError(`${actionLabel} requires a Git repository`);
  }
  if (wt.isLinked) {
    throw new SimError(
      `cannot run '${actionLabel}' inside a linked Git worktree (${wt.worktreeTop}); run from the primary worktree (${wt.primaryTop})`,
    );
  }
  const primaryTop = realpathSafe(wt.primaryTop);
  const branchRes = runGitReadOnly(primaryTop, ["symbolic-ref", "--short", "HEAD"]);
  const primaryBranch = branchRes.ok && branchRes.stdout ? branchRes.stdout : undefined;
  return { primaryTop, primaryBranch };
}

function isSymlinkPath(targetPath: string): boolean {
  try {
    return fs.lstatSync(targetPath).isSymbolicLink();
  } catch {
    return false;
  }
}

export function hasSymlinkedNodeModules(worktreeDir: string, simRelPrefix = ""): boolean {
  if (isSymlinkPath(path.join(worktreeDir, "node_modules"))) {
    return true;
  }
  if (simRelPrefix && simRelPrefix !== "." && !simRelPrefix.startsWith("..")) {
    if (isSymlinkPath(path.join(worktreeDir, simRelPrefix, "node_modules"))) {
      return true;
    }
  }
  return false;
}

export function readCandidateDiffStat(repoDir: string, baseCommit?: string, tipCommit?: string): string {
  if (!baseCommit || !tipCommit) {
    return "";
  }
  const res = runGitReadOnly(repoDir, ["diff", "--stat", `${baseCommit}..${tipCommit}`]);
  return res.ok ? res.stdout.trim() : "";
}

export function findMatchingQueueItems(slot: ProposalSlot, queueItems: QueueItem[]): QueueItem[] {
  const slotCanon = realpathSafe(slot.worktree);
  return queueItems
    .filter((item) => {
      if (item.worktree && realpathSafe(item.worktree) === slotCanon) {
        return true;
      }
      if (item.branch && item.branch === slot.branch) {
        return true;
      }
      return false;
    })
    .sort((a, b) => queueIdNum(a.id) - queueIdNum(b.id));
}

function tryRemoveEmptyTempBatchDir(dirPath: string): void {
  try {
    const tmpRoot = realpathSafe(os.tmpdir());
    const resolved = realpathSafe(dirPath);
    if (
      resolved !== tmpRoot &&
      resolved.startsWith(tmpRoot + path.sep) &&
      path.basename(resolved).startsWith("sim-propose-")
    ) {
      const entries = fs.readdirSync(resolved);
      if (entries.length === 0) {
        fs.rmdirSync(resolved);
      }
    }
  } catch {
    // Best-effort cleanup only.
  }
}

export function prepareProposalWorktrees(
  options: PrepareProposalWorktreesOptions,
): PrepareProposalWorktreesResult {
  const { primaryTop } = requirePrimaryGitWorktree(options.callingDir, "propose prepare");
  const simRelPrefix = path.relative(primaryTop, realpathSafe(options.simRoot));

  const headRes = runGit(primaryTop, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (headRes.missingGit) {
    throw new SimError("cannot run 'propose prepare': git is not available");
  }
  if (!headRes.ok || !COMMIT_HASH_RE.test(headRes.stdout)) {
    throw new SimError("propose prepare requires a Git repository with at least one commit");
  }
  const baseCommit = headRes.stdout.toLowerCase();

  const dirty = dirtyNonSimFiles(primaryTop, simRelPrefix, false);
  if (dirty.length > 0) {
    const preview = dirty.slice(0, 5).join(", ") + (dirty.length > 5 ? ", …" : "");
    throw new SimError(
      `primary worktree (${primaryTop}) has uncommitted tracked changes (${preview}); commit or stash them before running 'propose prepare'`,
    );
  }

  const batchLower = options.batchId.toLowerCase();
  const projectSeg = sanitizeDirSegment(options.projectName || path.basename(primaryTop), "repo");
  const rawParentDir = options.baseDir
    ? path.resolve(options.callingDir, options.baseDir)
    : path.join(os.tmpdir(), `sim-propose-${projectSeg}-${batchLower}`);
  const canonParentCheck = realpathSafe(rawParentDir);
  if (canonParentCheck === primaryTop || canonParentCheck.startsWith(primaryTop + path.sep)) {
    throw new SimError(`base_dir (${rawParentDir}) must be outside the Git repository (${primaryTop})`);
  }

  const planned: Array<{ index: number; branch: string; rawPath: string }> = [];
  for (let i = 1; i <= options.count; i += 1) {
    const branch = `sim/propose-${batchLower}-${i}`;
    const rawPath = path.join(rawParentDir, `${batchLower}-${i}`);
    if (runGitReadOnly(primaryTop, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).ok) {
      throw new SimError(`branch ${branch} already exists; clean up or choose a different batch`);
    }
    if (fs.existsSync(rawPath)) {
      throw new SimError(`worktree path ${rawPath} already exists; clean up or choose a different base_dir`);
    }
    planned.push({ index: i, branch, rawPath });
  }

  const parentExisted = fs.existsSync(rawParentDir);
  fs.mkdirSync(rawParentDir, { recursive: true });
  const resolvedParentDir = realpathSafe(rawParentDir);

  const created: ProposalSlot[] = [];
  try {
    for (const plan of planned) {
      const slotPath = path.join(resolvedParentDir, `${batchLower}-${plan.index}`);
      const addRes = runGit(primaryTop, ["worktree", "add", "-b", plan.branch, slotPath, baseCommit]);
      if (!addRes.ok) {
        throw new SimError(
          `failed to create worktree ${slotPath} on branch ${plan.branch}: ${addRes.stderr || addRes.stdout || "unknown error"}`,
        );
      }
      created.push({
        index: plan.index,
        branch: plan.branch,
        worktree: realpathSafe(slotPath),
      });
    }
  } catch (err) {
    for (const slot of [...created].reverse()) {
      runGit(primaryTop, ["worktree", "remove", "--force", slot.worktree]);
      runGit(primaryTop, ["branch", "-D", slot.branch]);
    }
    runGit(primaryTop, ["worktree", "prune"]);
    if (!parentExisted) {
      try {
        if (fs.existsSync(resolvedParentDir) && fs.readdirSync(resolvedParentDir).length === 0) {
          fs.rmdirSync(resolvedParentDir);
        }
      } catch {
        // Ignore rollback cleanup failure.
      }
    }
    throw err;
  }

  return {
    baseCommit,
    parentDir: resolvedParentDir,
    slots: created,
  };
}

export function inspectProposalBatch(
  simRoot: string,
  batch: ProposalBatch,
  queueItems: QueueItem[],
): ProposalBatchStatus {
  const wt = detectGitWorktree(simRoot);
  const primaryTop = wt ? realpathSafe(wt.primaryTop) : null;
  const simRelPrefix = primaryTop ? path.relative(primaryTop, realpathSafe(simRoot)) : "";

  const slots: ProposalSlotStatus[] = batch.slots.map((slot) => {
    const matched = findMatchingQueueItems(slot, queueItems);
    const queueIds = matched.map((item) => item.id);
    const queueStates = matched.map((item) => `${item.id} (${item.verdict ?? "awaiting feedback"})`);
    const exists = fs.existsSync(slot.worktree);
    const branchExists = primaryTop
      ? runGitReadOnly(primaryTop, ["show-ref", "--verify", "--quiet", `refs/heads/${slot.branch}`]).ok
      : false;
    const symlinkedNodeModules = exists ? hasSymlinkedNodeModules(slot.worktree, simRelPrefix) : false;

    let clean = false;
    let commitsAhead = 0;
    let hasMerges = false;
    let headCommit: string | undefined;

    if (exists) {
      clean = dirtyNonSimFiles(slot.worktree, simRelPrefix, true).length === 0;
      const headRes = runGitReadOnly(slot.worktree, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
      if (headRes.ok && COMMIT_HASH_RE.test(headRes.stdout)) {
        headCommit = headRes.stdout.toLowerCase();
      }
      const countRes = runGitReadOnly(slot.worktree, ["rev-list", "--count", `${batch.base_commit}..HEAD`]);
      if (countRes.ok && /^\d+$/.test(countRes.stdout)) {
        commitsAhead = Number(countRes.stdout);
      }
      const mergesRes = runGitReadOnly(slot.worktree, ["rev-list", "--merges", `${batch.base_commit}..HEAD`]);
      hasMerges = Boolean(mergesRes.ok && mergesRes.stdout);
    }

    const candidates: ProposalSlotCandidate[] = matched.map((item) => {
      const baseCommit = item.base_commit ?? batch.base_commit;
      const tipCommit = item.tip_commit ?? headCommit;
      const diffStat = primaryTop ? readCandidateDiffStat(primaryTop, baseCommit, tipCommit) : "";
      return {
        id: item.id,
        what: item.what,
        ...(item.predicted ? { predicted: item.predicted } : {}),
        files: item.files,
        ...(item.verdict ? { verdict: item.verdict } : {}),
        ...(baseCommit ? { base_commit: baseCommit } : {}),
        ...(tipCommit ? { tip_commit: tipCommit } : {}),
        diff_stat: diffStat,
      };
    });

    const issues: string[] = [];
    if (!exists) {
      if (branchExists || queueIds.length > 0) {
        issues.push("missing worktree");
      }
    } else {
      if (!clean) issues.push("dirty");
      if (commitsAhead === 0) issues.push("no commits");
      if (hasMerges) issues.push("merge commits");
      if (symlinkedNodeModules) issues.push("symlinked node_modules");
      if (queueIds.length === 0) issues.push("not queued");
    }

    const ready = exists && issues.length === 0;
    return {
      index: slot.index,
      branch: slot.branch,
      worktree: slot.worktree,
      exists,
      branch_exists: branchExists,
      clean,
      commits_ahead: commitsAhead,
      has_merges: hasMerges,
      symlinked_node_modules: symlinkedNodeModules,
      ...(headCommit ? { head_commit: headCommit } : {}),
      queue_ids: queueIds,
      queue_states: queueStates,
      candidates,
      ready,
      issues,
    };
  });

  return {
    id: batch.id,
    base_commit: batch.base_commit,
    created_at: batch.created_at,
    goal: batch.goal,
    ...(batch.baseline ? { baseline: batch.baseline } : {}),
    ...(batch.eval_cmd ? { eval_cmd: batch.eval_cmd } : {}),
    ...(batch.setup_cmd ? { setup_cmd: batch.setup_cmd } : {}),
    slots,
  };
}

export function removeProposalSlot(
  primaryTop: string,
  primaryBranch: string | undefined,
  slot: ProposalSlot,
): RemoveProposalSlotResult {
  const notes: string[] = [];
  let removedWorktree = false;
  let removedBranch = false;

  if (fs.existsSync(slot.worktree)) {
    const rmRes = runGit(primaryTop, ["worktree", "remove", "--force", slot.worktree]);
    if (rmRes.ok) {
      removedWorktree = true;
      notes.push(`removed worktree ${slot.worktree}`);
    } else {
      fs.rmSync(slot.worktree, { recursive: true, force: true });
      runGit(primaryTop, ["worktree", "prune"]);
      removedWorktree = true;
      notes.push(`removed orphan directory ${slot.worktree}`);
    }
  } else {
    runGit(primaryTop, ["worktree", "prune"]);
  }

  if (
    slot.branch &&
    slot.branch !== primaryBranch &&
    runGitReadOnly(primaryTop, ["show-ref", "--verify", "--quiet", `refs/heads/${slot.branch}`]).ok
  ) {
    const delRes = runGit(primaryTop, ["branch", "-D", slot.branch]);
    if (!delRes.ok) {
      throw new SimError(`failed to delete branch ${slot.branch}: ${delRes.stderr || delRes.stdout}`);
    }
    removedBranch = true;
    notes.push(`deleted branch ${slot.branch}`);
  }

  tryRemoveEmptyTempBatchDir(path.dirname(slot.worktree));
  return { removedWorktree, removedBranch, notes };
}
