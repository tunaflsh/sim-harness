import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { PROPOSE_WORKTREES_DIR, SIM_DIR } from "../config.js";
import { SimError } from "../core/errors.js";
import { realpathSafe } from "../core/fs.js";
import { COMMIT_HASH_RE, detectGitWorktree, runGit, runGitReadOnly } from "../core/git.js";
import type { ProposalBatch, ProposalSlot } from "../proposals.js";
import { sanitizeDirSegment } from "../proposals.js";
import { queueIdNum, type QueueItem } from "../queue.js";
import { dirtyNonSimFiles } from "./worktree-helpers.js";

export const PROPOSE_DIR_ENV = "SIM_PROPOSE_DIR";
export const PROPOSE_DIR_GIT_KEY = "sim.proposeDir";

export interface PrepareProposalWorktreesOptions {
  simRoot: string;
  callingDir: string;
  batchId: string;
  count: number;
  parentDir?: string;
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

function isWithinDir(candidate: string, parentDir: string): boolean {
  return candidate === parentDir || candidate.startsWith(parentDir + path.sep);
}

export function proposeProjectDirName(canonSimRoot: string): string {
  const projectSeg = sanitizeDirSegment(path.basename(canonSimRoot), "repo");
  const shortHash = crypto.createHash("sha256").update(canonSimRoot).digest("hex").slice(0, 6);
  return `sim-${projectSeg}-${shortHash}`;
}

function expandHomeDir(raw: string, env?: NodeJS.ProcessEnv): string {
  const home = env?.HOME || env?.USERPROFILE || os.homedir();
  if (raw === "~") {
    return home;
  }
  if (raw.startsWith("~/") || raw.startsWith("~\\")) {
    return path.join(home, raw.slice(2));
  }
  return raw;
}

function readGitProposeDir(
  primaryTop: string,
  scope: "local" | "global",
  env?: NodeJS.ProcessEnv,
): string | undefined {
  const extraEnv = env
    ? Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
    : undefined;
  const res = runGit(primaryTop, ["config", `--${scope}`, "--includes", "--get", PROPOSE_DIR_GIT_KEY], extraEnv);
  if (!res.ok) {
    return undefined;
  }
  return res.stdout;
}

function spaceHintForError(detail: string): string {
  return /no space left on device|enospc/i.test(detail)
    ? `; if tmpfs is full, set \`git config ${PROPOSE_DIR_GIT_KEY} ${PROPOSE_WORKTREES_DIR}\` or \`${PROPOSE_DIR_ENV}=/path/to/mount\``
    : "";
}

function resolveConfiguredProposeDir(options: {
  raw: string;
  source: string;
  simRoot: string;
  canonSimRoot: string;
  canonPrimaryTop: string;
  allowedWorktreesRoot: string;
  env?: NodeJS.ProcessEnv;
}): string {
  const { raw, source, simRoot, canonSimRoot, canonPrimaryTop, allowedWorktreesRoot, env } = options;
  if (raw === "") {
    throw new SimError(
      `${source} cannot be empty; set it to "${PROPOSE_WORKTREES_DIR}" or an external directory outside the Git repository (${canonPrimaryTop}), or unset it`,
    );
  }
  const expanded = expandHomeDir(raw, env);
  const resolved = path.resolve(simRoot, expanded);
  const canon = realpathSafe(resolved);
  const outsideRepo = !isWithinDir(canon, canonPrimaryTop);
  const insideSimWorktrees = isWithinDir(canon, allowedWorktreesRoot);
  if (!outsideRepo && !insideSimWorktrees) {
    throw new SimError(
      `${source} (${raw}) must be "${PROPOSE_WORKTREES_DIR}" (or a subdirectory under it) or a directory outside the Git repository (${canonPrimaryTop})`,
    );
  }
  if (insideSimWorktrees) {
    return resolved;
  }
  return path.join(resolved, proposeProjectDirName(canonSimRoot));
}

export function resolveProposeParentDir(options: {
  simRoot: string;
  primaryTop: string;
  env?: NodeJS.ProcessEnv;
}): string {
  const { simRoot, primaryTop, env } = options;
  const canonSimRoot = realpathSafe(simRoot);
  const canonPrimaryTop = realpathSafe(primaryTop);
  const allowedWorktreesRoot = realpathSafe(path.join(canonSimRoot, SIM_DIR, "worktrees"));

  const localGitRaw = readGitProposeDir(canonPrimaryTop, "local", env);
  if (localGitRaw !== undefined) {
    return resolveConfiguredProposeDir({
      raw: localGitRaw,
      source: `git config --local ${PROPOSE_DIR_GIT_KEY}`,
      simRoot,
      canonSimRoot,
      canonPrimaryTop,
      allowedWorktreesRoot,
      env,
    });
  }

  const envRaw = (env ?? process.env)[PROPOSE_DIR_ENV];
  if (envRaw !== undefined && envRaw.trim() !== "") {
    return resolveConfiguredProposeDir({
      raw: envRaw.trim(),
      source: PROPOSE_DIR_ENV,
      simRoot,
      canonSimRoot,
      canonPrimaryTop,
      allowedWorktreesRoot,
      env,
    });
  }

  const globalGitRaw = readGitProposeDir(canonPrimaryTop, "global", env);
  if (globalGitRaw !== undefined) {
    return resolveConfiguredProposeDir({
      raw: globalGitRaw,
      source: `git config --global ${PROPOSE_DIR_GIT_KEY}`,
      simRoot,
      canonSimRoot,
      canonPrimaryTop,
      allowedWorktreesRoot,
      env,
    });
  }

  const defaultDir = path.join(os.tmpdir(), proposeProjectDirName(canonSimRoot));
  const canonDefault = realpathSafe(defaultDir);
  if (isWithinDir(canonDefault, canonPrimaryTop)) {
    throw new SimError(
      `default temp worktree directory (${defaultDir}) falls inside the Git repository (${canonPrimaryTop}); set \`git config ${PROPOSE_DIR_GIT_KEY} ${PROPOSE_WORKTREES_DIR}\` or \`${PROPOSE_DIR_ENV}\``,
    );
  }
  return defaultDir;
}

function tryRemoveEmptyProposalParentDirs(dirPath: string, simRoot?: string): void {
  try {
    const resolved = realpathSafe(dirPath);
    if (simRoot) {
      const canonSimRoot = realpathSafe(simRoot);
      const worktreesRoot = realpathSafe(path.join(canonSimRoot, SIM_DIR, "worktrees"));
      if (isWithinDir(resolved, worktreesRoot)) {
        let cur = resolved;
        while (isWithinDir(cur, worktreesRoot)) {
          if (!fs.existsSync(cur)) {
            if (cur === worktreesRoot) break;
            cur = path.dirname(cur);
            continue;
          }
          if (fs.readdirSync(cur).length > 0) {
            break;
          }
          fs.rmdirSync(cur);
          if (cur === worktreesRoot) {
            break;
          }
          cur = path.dirname(cur);
        }
        return;
      }

      const expectedProjectDir = proposeProjectDirName(canonSimRoot);
      if (path.basename(resolved) === expectedProjectDir) {
        if (fs.existsSync(resolved) && fs.readdirSync(resolved).length === 0) {
          fs.rmdirSync(resolved);
        }
        return;
      }
    }

    const tmpRoot = realpathSafe(os.tmpdir());
    const baseName = path.basename(resolved);
    if (
      resolved !== tmpRoot &&
      resolved.startsWith(tmpRoot + path.sep) &&
      (baseName.startsWith("sim-propose-") || /^sim-.+-[0-9a-f]{6}$/.test(baseName))
    ) {
      if (fs.existsSync(resolved) && fs.readdirSync(resolved).length === 0) {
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
  const rawParentDir =
    options.parentDir !== undefined
      ? path.resolve(options.simRoot, options.parentDir)
      : resolveProposeParentDir({
          simRoot: options.simRoot,
          primaryTop,
        });
  const allowedWorktreesRoot = realpathSafe(path.join(options.simRoot, SIM_DIR, "worktrees"));
  const canonParentCheck = realpathSafe(rawParentDir);
  if (isWithinDir(canonParentCheck, primaryTop) && !isWithinDir(canonParentCheck, allowedWorktreesRoot)) {
    throw new SimError(
      `propose worktree directory (${rawParentDir}) must be "${PROPOSE_WORKTREES_DIR}" (or a subdirectory under it) or outside the Git repository (${primaryTop})`,
    );
  }

  const planned: Array<{ index: number; branch: string; rawPath: string }> = [];
  for (let i = 1; i <= options.count; i += 1) {
    const branch = `sim/propose-${batchLower}-${i}`;
    const rawPath = path.join(rawParentDir, `${batchLower}-${i}`);
    if (runGitReadOnly(primaryTop, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).ok) {
      throw new SimError(`branch ${branch} already exists; clean up the existing branch before running 'propose'`);
    }
    if (fs.existsSync(rawPath)) {
      throw new SimError(`worktree path ${rawPath} already exists; clean up before running 'propose'`);
    }
    planned.push({ index: i, branch, rawPath });
  }

  const parentExisted = fs.existsSync(rawParentDir);
  try {
    fs.mkdirSync(rawParentDir, { recursive: true });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new SimError(`failed to create proposal worktree root ${rawParentDir}: ${detail}${spaceHintForError(detail)}`);
  }
  const resolvedParentDir = realpathSafe(rawParentDir);

  const created: ProposalSlot[] = [];
  let failingPlan: { branch: string; slotPath: string } | null = null;
  try {
    for (const plan of planned) {
      const slotPath = path.join(resolvedParentDir, `${batchLower}-${plan.index}`);
      failingPlan = { branch: plan.branch, slotPath };
      const addRes = runGit(primaryTop, ["worktree", "add", "-b", plan.branch, slotPath, baseCommit]);
      if (!addRes.ok) {
        const detail = addRes.stderr || addRes.stdout || "unknown error";
        throw new SimError(
          `failed to create worktree ${slotPath} on branch ${plan.branch}: ${detail}${spaceHintForError(detail)}`,
        );
      }
      failingPlan = null;
      created.push({
        index: plan.index,
        branch: plan.branch,
        worktree: realpathSafe(slotPath),
      });
    }
  } catch (err) {
    if (failingPlan) {
      if (fs.existsSync(failingPlan.slotPath)) {
        const rmFail = runGit(primaryTop, ["worktree", "remove", "--force", failingPlan.slotPath]);
        if (!rmFail.ok) {
          try {
            fs.rmSync(failingPlan.slotPath, { recursive: true, force: true });
          } catch {
            // ignore
          }
        }
      }
      runGit(primaryTop, ["worktree", "prune"]);
      if (runGitReadOnly(primaryTop, ["show-ref", "--verify", "--quiet", `refs/heads/${failingPlan.branch}`]).ok) {
        runGit(primaryTop, ["branch", "-D", failingPlan.branch]);
      }
    }
    for (const slot of [...created].reverse()) {
      runGit(primaryTop, ["worktree", "remove", "--force", slot.worktree]);
      runGit(primaryTop, ["branch", "-D", slot.branch]);
    }
    runGit(primaryTop, ["worktree", "prune"]);
    if (!parentExisted) {
      tryRemoveEmptyProposalParentDirs(resolvedParentDir, options.simRoot);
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
  simRoot?: string,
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

  tryRemoveEmptyProposalParentDirs(path.dirname(slot.worktree), simRoot ?? primaryTop);
  return { removedWorktree, removedBranch, notes };
}
