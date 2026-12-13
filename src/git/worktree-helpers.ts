import * as fs from "node:fs";
import * as path from "node:path";

import { SIM_DIR, SKILL_DRAFTS_DIR } from "../config.js";
import { SimError } from "../core/errors.js";
import { atomicWrite, isExistingFile, realpathSafe } from "../core/fs.js";
import { commitPatchId, listConflictedFiles, parsePorcelainZPaths, resolveGitDir, runGit } from "../core/git.js";
import { normalizeSlashes } from "../core/utils.js";
import type { PromoteGitActionOptions, QueueGitProvenance } from "./types.js";

function simPathPrefix(simRelPrefix: string): string {
  return simRelPrefix ? `${normalizeSlashes(simRelPrefix).replace(/\/+$/, "")}/${SIM_DIR}` : SIM_DIR;
}

export function dirtyNonSimFiles(worktreeDir: string, simRelPrefix: string, includeUntracked: boolean): string[] {
  const res = runGit(
    worktreeDir,
    ["status", "--porcelain=v1", includeUntracked ? "--untracked-files=all" : "--untracked-files=no", "-z"],
    undefined,
    { trim: false },
  );
  if (!res.ok) {
    throw new SimError(
      `failed to inspect git status in ${worktreeDir}: ${res.stderr || res.stdout || "unknown error"}`,
    );
  }
  if (!res.stdout) {
    return [];
  }
  const simPrefix = simPathPrefix(simRelPrefix);
  const isSimPath = (p: string): boolean => {
    const norm = normalizeSlashes(p);
    return norm === simPrefix || norm.startsWith(`${simPrefix}/`);
  };
  return parsePorcelainZPaths(res.stdout).filter((filePath) => !isSimPath(filePath));
}

export function snapshotAndCleanTrackedSim(worktreeDir: string, simRelPrefix: string): Map<string, Buffer | null> {
  const simPrefix = simPathPrefix(simRelPrefix);
  const res = runGit(
    worktreeDir,
    ["status", "--porcelain=v1", "--untracked-files=no", "-z", "--", simPrefix],
    undefined,
    { trim: false },
  );
  const saved = new Map<string, Buffer | null>();
  if (!res.ok || !res.stdout) {
    return saved;
  }
  const trackedPaths = parsePorcelainZPaths(res.stdout);
  for (const rel of trackedPaths) {
    const abs = path.join(worktreeDir, rel);
    try {
      saved.set(rel, fs.readFileSync(abs));
    } catch {
      saved.set(rel, null);
    }
  }
  if (trackedPaths.length > 0) {
    runGit(worktreeDir, ["checkout", "HEAD", "--", ...trackedPaths]);
  }
  return saved;
}

export function restoreTrackedSimSnapshot(worktreeDir: string, saved: Map<string, Buffer | null>): void {
  for (const [rel, content] of saved) {
    const abs = path.join(worktreeDir, rel);
    if (content === null) {
      try {
        fs.unlinkSync(abs);
      } catch {
        // Already absent.
      }
    } else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
  }
}

export function checkNoUnfinishedGitOp(worktreeDir: string, qid: string, label: string): void {
  const gitDirAbs = resolveGitDir(worktreeDir);
  const formatConflicts = () => {
    const conflicts = listConflictedFiles(worktreeDir);
    return conflicts.length > 0 ? `\n  conflicted files:\n${conflicts.map((f) => `    - ${f}`).join("\n")}` : "";
  };
  if (fs.existsSync(path.join(gitDirAbs, "MERGE_HEAD"))) {
    throw new SimError(
      `${label} (${worktreeDir}) has an unfinished merge.${formatConflicts()}\nResolve and commit the merge (or run \`git merge --abort\`) before running \`promote\` for ${qid}.`,
    );
  }
  if (fs.existsSync(path.join(gitDirAbs, "CHERRY_PICK_HEAD"))) {
    throw new SimError(
      `${label} (${worktreeDir}) has an unfinished cherry-pick.${formatConflicts()}\nResolve and run \`git cherry-pick --continue\` (or \`git cherry-pick --abort\`) before running \`promote\` for ${qid}.`,
    );
  }
  if (fs.existsSync(path.join(gitDirAbs, "rebase-merge")) || fs.existsSync(path.join(gitDirAbs, "rebase-apply"))) {
    throw new SimError(
      `${label} (${worktreeDir}) has an unfinished rebase.${formatConflicts()}\nResolve and run \`git rebase --continue\` (or \`git rebase --abort\`) before running \`promote\` for ${qid}.`,
    );
  }
  if (fs.existsSync(path.join(gitDirAbs, "REVERT_HEAD"))) {
    throw new SimError(
      `${label} (${worktreeDir}) has an unfinished revert.${formatConflicts()}\nResolve and run \`git revert --continue\` (or \`git revert --abort\`) before running \`promote\` for ${qid}.`,
    );
  }
  if (fs.existsSync(path.join(gitDirAbs, "sequencer", "todo"))) {
    throw new SimError(
      `${label} (${worktreeDir}) has an unfinished cherry-pick/revert sequencer.${formatConflicts()}\nFinish with \`git cherry-pick --continue\` / \`git revert --continue\` (or \`--abort\`) before running \`promote\` for ${qid}.`,
    );
  }
}

export function currentBranchLabel(worktreeDir: string): string {
  const branchRes = runGit(worktreeDir, ["symbolic-ref", "--short", "HEAD"]);
  return branchRes.ok && branchRes.stdout ? branchRes.stdout : "HEAD";
}

export function formatRangeShort(prov: QueueGitProvenance): string {
  if (prov.base_commit && prov.tip_commit) {
    return `${prov.base_commit.slice(0, 7)}..${prov.tip_commit.slice(0, 7)}`;
  }
  if (prov.tip_commit) {
    return prov.tip_commit.slice(0, 7);
  }
  return "";
}

export function computeRebaseRemap(params: {
  targetDir: string;
  baseCommit: string;
  droppedCommits: string[];
  oldAfter: string[];
  otherPending: PromoteGitActionOptions["otherPending"];
}): { newCount: number; remappedIds: string[]; remappedCommits: Map<string, { base_commit?: string; tip_commit?: string }> } {
  const { targetDir, baseCommit, droppedCommits, oldAfter, otherPending } = params;
  const remappedCommits = new Map<string, { base_commit?: string; tip_commit?: string }>();
  const commitMap = new Map<string, string>();
  for (const d of droppedCommits) {
    commitMap.set(d.toLowerCase(), baseCommit.toLowerCase());
  }

  const newAfterRes = runGit(targetDir, ["rev-list", "--reverse", `${baseCommit}..HEAD`]);
  const newAfter =
    newAfterRes.ok && newAfterRes.stdout
      ? newAfterRes.stdout
          .split(/\r?\n/)
          .filter(Boolean)
          .map((s) => s.toLowerCase())
      : [];
  if (newAfter.length === oldAfter.length) {
    for (let i = 0; i < oldAfter.length; i++) {
      commitMap.set(oldAfter[i].toLowerCase(), newAfter[i]);
    }
  } else {
    const newPatchIds = newAfter.map((sha) => ({ sha, pid: commitPatchId(targetDir, sha) }));
    let cursor = 0;
    let lastMapped = baseCommit.toLowerCase();
    for (const oldSha of oldAfter) {
      const oldPid = commitPatchId(targetDir, oldSha);
      let matchedIdx = -1;
      if (oldPid) {
        for (let j = cursor; j < newPatchIds.length; j++) {
          if (newPatchIds[j].pid === oldPid) {
            matchedIdx = j;
            break;
          }
        }
      }
      if (matchedIdx !== -1) {
        lastMapped = newPatchIds[matchedIdx].sha;
        commitMap.set(oldSha.toLowerCase(), lastMapped);
        cursor = matchedIdx + 1;
      } else {
        commitMap.set(oldSha.toLowerCase(), lastMapped);
      }
    }
  }

  const targetCanon = realpathSafe(targetDir);
  const remappedIds: string[] = [];
  for (const other of otherPending) {
    if (!other.worktree || realpathSafe(other.worktree) !== targetCanon) continue;
    const nextBase =
      other.base_commit && commitMap.has(other.base_commit.toLowerCase())
        ? commitMap.get(other.base_commit.toLowerCase())!
        : other.base_commit;
    const nextTip =
      other.tip_commit && commitMap.has(other.tip_commit.toLowerCase())
        ? commitMap.get(other.tip_commit.toLowerCase())!
        : other.tip_commit;
    if (nextBase !== other.base_commit || nextTip !== other.tip_commit) {
      remappedCommits.set(other.id, { base_commit: nextBase, tip_commit: nextTip });
      remappedIds.push(other.id);
    }
  }

  return { newCount: newAfter.length, remappedIds, remappedCommits };
}

export function formatRebaseRemapNote(params: {
  rangeLabel: string;
  branchLabel: string;
  newCount: number;
  remappedIds: string[];
}): string {
  const { rangeLabel, branchLabel, newCount, remappedIds } = params;
  const remapSuffix = remappedIds.length > 0 ? `; remapped ${remappedIds.join(", ")}` : "";
  return `removed ${rangeLabel} from ${branchLabel} (rebased ${newCount} commit(s)${remapSuffix})`;
}

export function removeWorktreeDir(primaryTop: string, itemWorktree: string): string {
  const rmRes = runGit(primaryTop, ["worktree", "remove", "--force", itemWorktree]);
  if (!rmRes.ok) {
    throw new SimError(`failed to remove worktree ${itemWorktree}: ${rmRes.stderr || rmRes.stdout}`);
  }
  return `removed worktree ${itemWorktree}`;
}

export function removeUnsharedBranch(params: {
  primaryTop: string;
  primaryBranch?: string;
  branch?: string;
  sharedBranchIds: string[];
  verifiedTip?: string;
  rangeLabel?: string;
}): string[] {
  const { primaryTop, primaryBranch, branch, sharedBranchIds, verifiedTip, rangeLabel } = params;
  const notes: string[] = [];
  if (!branch || branch === primaryBranch) {
    return notes;
  }
  if (sharedBranchIds.length > 0) {
    notes.push(`kept branch ${branch} (still referenced by ${sharedBranchIds.join(", ")})`);
    return notes;
  }
  if (!runGit(primaryTop, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).ok) {
    return notes;
  }
  const extraRes = verifiedTip
    ? runGit(primaryTop, ["rev-list", "--count", `${verifiedTip}..refs/heads/${branch}`])
    : null;
  if (!extraRes || (extraRes.ok && Number(extraRes.stdout) === 0)) {
    const delRes = runGit(primaryTop, ["branch", "-D", branch]);
    if (!delRes.ok) {
      throw new SimError(`failed to delete branch ${branch}: ${delRes.stderr || delRes.stdout}`);
    }
    notes.push(`deleted branch ${branch}`);
  } else {
    notes.push(`kept branch ${branch} (has unlanded commits beyond ${rangeLabel || "tip"})`);
  }
  return notes;
}

export function carryOverLinkedSkillDrafts(simRoot: string, itemWorktree: string, simRelPrefix: string): string | null {
  const srcDraftsDir = simRelPrefix
    ? path.join(itemWorktree, simRelPrefix, SKILL_DRAFTS_DIR)
    : path.join(itemWorktree, SKILL_DRAFTS_DIR);
  const dstDraftsDir = path.join(simRoot, SKILL_DRAFTS_DIR);
  let entries: fs.Dirent[];
  try {
    if (!fs.statSync(srcDraftsDir).isDirectory()) {
      return null;
    }
    if (realpathSafe(srcDraftsDir) === realpathSafe(dstDraftsDir)) {
      return null;
    }
    entries = fs.readdirSync(srcDraftsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const copied: string[] = [];
  for (const e of entries) {
    if (e.isSymbolicLink() || e.name.startsWith(".") || !e.name.endsWith(".md")) {
      continue;
    }
    const stem = e.name.slice(0, -3);
    if (!stem || stem.includes("..")) {
      continue;
    }
    const srcPath = path.join(srcDraftsDir, e.name);
    if (!isExistingFile(srcPath)) {
      continue;
    }
    atomicWrite(path.join(dstDraftsDir, e.name), fs.readFileSync(srcPath, "utf8"));
    copied.push(e.name);
  }
  if (copied.length === 0) {
    return null;
  }
  return `carried over ${copied.length} skill draft(s) to ${SKILL_DRAFTS_DIR}/ (${copied.join(", ")})`;
}

export function cleanupLandedLinkedWorktree(params: {
  simRoot: string;
  simRelPrefix: string;
  primaryTop: string;
  primaryBranch?: string;
  itemWorktree?: string;
  branch?: string;
  verifiedTip?: string;
  rangeLabel: string;
  sharedWtIds: string[];
  sharedBranchIds: string[];
}): string[] {
  const {
    simRoot,
    simRelPrefix,
    primaryTop,
    primaryBranch,
    itemWorktree,
    branch,
    verifiedTip,
    rangeLabel,
    sharedWtIds,
    sharedBranchIds,
  } = params;
  const notes: string[] = [];
  if (itemWorktree) {
    if (fs.existsSync(itemWorktree)) {
      const carried = carryOverLinkedSkillDrafts(simRoot, itemWorktree, simRelPrefix);
      if (carried) {
        notes.push(carried);
      }
    }
    if (sharedWtIds.length > 0) {
      notes.push(`kept worktree ${itemWorktree} (still referenced by ${sharedWtIds.join(", ")})`);
    } else if (fs.existsSync(itemWorktree)) {
      notes.push(removeWorktreeDir(primaryTop, itemWorktree));
    } else {
      runGit(primaryTop, ["worktree", "prune"]);
    }
  }

  notes.push(
    ...removeUnsharedBranch({
      primaryTop,
      primaryBranch,
      branch,
      sharedBranchIds,
      verifiedTip,
      rangeLabel,
    }),
  );
  return notes;
}

export interface WorktreeContext {
  primaryBranch?: string;
  itemWorktree?: string;
  isLinkedSource: boolean;
  sharedWtIds: string[];
  sharedBranchIds: string[];
}

export function resolveWorktreeContext(
  primaryTop: string,
  provenance: QueueGitProvenance,
  otherPending: PromoteGitActionOptions["otherPending"],
): WorktreeContext {
  const primaryBranchRes = runGit(primaryTop, ["symbolic-ref", "--short", "HEAD"]);
  const primaryBranch = primaryBranchRes.ok && primaryBranchRes.stdout ? primaryBranchRes.stdout : undefined;
  const itemWorktree = provenance.worktree ? realpathSafe(provenance.worktree) : undefined;
  const isLinkedSource = Boolean(itemWorktree && itemWorktree !== primaryTop);
  const sharedWtIds = itemWorktree
    ? otherPending.filter((o) => o.worktree && realpathSafe(o.worktree) === itemWorktree).map((o) => o.id)
    : [];
  const sharedBranchIds = provenance.branch
    ? otherPending.filter((o) => o.branch === provenance.branch).map((o) => o.id)
    : [];
  return { primaryBranch, itemWorktree, isLinkedSource, sharedWtIds, sharedBranchIds };
}
