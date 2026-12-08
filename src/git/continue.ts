import * as fs from "node:fs";
import * as path from "node:path";

import { SimError } from "../core/errors.js";
import { realpathSafe } from "../core/fs.js";
import { detectGitWorktree, listConflictedFiles, resolveGitDir, runGit } from "../core/git.js";
import {
  PromoteConflictError,
  type ContinuePromoteGitOptions,
  type ContinuePromoteGitResult,
  type PendingGitOp,
} from "./types.js";
import {
  cleanupLandedLinkedWorktree,
  computeRebaseRemap,
  formatRangeShort,
  resolveWorktreeContext,
} from "./worktree-helpers.js";

export function continueGitConflictOp(params: {
  targetDir: string;
  qid: string;
  pendingOp: PendingGitOp;
  inProgress: boolean;
  gitSubcommand: "cherry-pick" | "rebase";
  conflictTitle: string;
  abortCmd: string;
  isAborted: () => boolean;
}): { aborted: boolean } {
  const { targetDir, qid, pendingOp, inProgress, gitSubcommand, conflictTitle, abortCmd, isAborted } = params;
  if (inProgress) {
    const unresolved = listConflictedFiles(targetDir);
    if (unresolved.length > 0) {
      throw new SimError(
        `unresolved ${gitSubcommand} conflict(s) remain for ${qid}:\n` +
          `  conflicted files:\n${unresolved.map((f) => `    - ${f}`).join("\n")}\n` +
          `Resolve and stage them with \`git add <files>\`, then re-run \`promote\` for ${qid} with \`continue: true\` (\`sim promote ${qid} --continue\`).`,
      );
    }
    const contRes = runGit(targetDir, ["-c", "commit.gpgsign=false", gitSubcommand, "--continue"], {
      GIT_EDITOR: "true",
    });
    if (!contRes.ok) {
      const nextConflicts = listConflictedFiles(targetDir);
      if (nextConflicts.length > 0) {
        throw new PromoteConflictError(
          `${conflictTitle}:\n` +
            `  conflicted files:\n${nextConflicts.map((f) => `    - ${f}`).join("\n")}\n` +
            `Resolve the conflicts and run \`git add <files>\`, then call \`promote\` for ${qid} with \`continue: true\` (\`sim promote ${qid} --continue\`) — or abort with \`${abortCmd}\`.`,
          pendingOp,
        );
      }
      throw new SimError(
        `git ${gitSubcommand} --continue failed for ${qid}: ${contRes.stderr || contRes.stdout || "unknown error"}`,
      );
    }
    return { aborted: false };
  }

  return { aborted: isAborted() };
}

/**
 * Resume an interrupted cherry-pick or rebase conflict for `promote --continue` (`continue: true`):
 * - If git is still paused on the conflict, runs `git cherry-pick --continue` / `git rebase --continue`
 *   (throwing `PromoteConflictError` again if a subsequent commit in a multi-commit range also conflicts).
 * - If the user aborted (`git cherry-pick --abort` / `git rebase --abort`), returns `{ aborted: true }`
 *   so callers can clear `pending_git_op` and report cleanly.
 * - Once complete, finishes linked worktree/branch cleanup (for cherry-pick) or remaps stacked `Q#`
 *   commits (for rebase).
 */
export function continuePromoteGitAction(options: ContinuePromoteGitOptions): ContinuePromoteGitResult {
  const { simRoot, qid, provenance, pendingOp, otherPending } = options;
  const wt = detectGitWorktree(simRoot);
  if (!wt) {
    throw new SimError(`cannot continue git operation for ${qid} outside a git repository`);
  }
  const primaryTop = realpathSafe(wt.primaryTop);
  const targetDir = realpathSafe(pendingOp.target_dir);
  const gitDirAbs = resolveGitDir(targetDir);
  const { primaryBranch, itemWorktree, isLinkedSource, sharedWtIds, sharedBranchIds } = resolveWorktreeContext(
    primaryTop,
    provenance,
    otherPending,
  );
  const rangeLabel = formatRangeShort({
    base_commit: pendingOp.base_commit ?? provenance.base_commit,
    tip_commit: pendingOp.tip_commit,
  });
  const notes: string[] = [];

  if (pendingOp.kind === "cherry-pick") {
    const { aborted } = continueGitConflictOp({
      targetDir,
      qid,
      pendingOp,
      inProgress: fs.existsSync(path.join(gitDirAbs, "CHERRY_PICK_HEAD")),
      gitSubcommand: "cherry-pick",
      conflictTitle: `cherry-pick conflict while continuing ${qid} (${rangeLabel}) into ${targetDir}`,
      abortCmd: "git cherry-pick --abort",
      isAborted: () => {
        const curHead = runGit(targetDir, ["rev-parse", "HEAD"]).stdout.toLowerCase();
        return curHead === pendingOp.head_before.toLowerCase();
      },
    });
    if (aborted) {
      return { notes: [], aborted: true };
    }

    notes.push(`cherry-picked ${rangeLabel || pendingOp.tip_commit.slice(0, 7)} onto ${primaryBranch ?? "HEAD"}`);
    if (isLinkedSource) {
      notes.push(
        ...cleanupLandedLinkedWorktree({
          primaryTop,
          primaryBranch,
          itemWorktree,
          branch: provenance.branch,
          verifiedTip: pendingOp.tip_commit,
          rangeLabel,
          sharedWtIds,
          sharedBranchIds,
        }),
      );
    }
    return { notes };
  }

  // pendingOp.kind === "rebase"
  const { aborted } = continueGitConflictOp({
    targetDir,
    qid,
    pendingOp,
    inProgress:
      fs.existsSync(path.join(gitDirAbs, "rebase-merge")) || fs.existsSync(path.join(gitDirAbs, "rebase-apply")),
    gitSubcommand: "rebase",
    conflictTitle: `rebase conflict while continuing removal of ${qid} (${rangeLabel}) from ${targetDir}`,
    abortCmd: "git rebase --abort",
    // If tip_commit is still an ancestor of HEAD, the rebase was aborted!
    isAborted: () => runGit(targetDir, ["merge-base", "--is-ancestor", pendingOp.tip_commit, "HEAD"]).ok,
  });
  if (aborted) {
    return { notes: [], aborted: true };
  }

  const branchRes = runGit(targetDir, ["symbolic-ref", "--short", "HEAD"]);
  const branchLabel = branchRes.ok && branchRes.stdout ? branchRes.stdout : "HEAD";
  const baseCommit = pendingOp.base_commit ?? provenance.base_commit;
  let remappedCommits: Map<string, { base_commit?: string; tip_commit?: string }> | undefined;
  if (baseCommit) {
    const remap = computeRebaseRemap({
      targetDir,
      baseCommit,
      droppedCommits: pendingOp.dropped_commits ?? [],
      oldAfter: pendingOp.old_after ?? [],
      otherPending,
    });
    remappedCommits = remap.remappedCommits;
    const remapSuffix = remap.remappedIds.length > 0 ? `; remapped ${remap.remappedIds.join(", ")}` : "";
    notes.push(`removed ${rangeLabel} from ${branchLabel} (rebased ${remap.newCount} commit(s)${remapSuffix})`);
  } else {
    notes.push(`removed ${rangeLabel} from ${branchLabel}`);
  }
  if (isLinkedSource && itemWorktree && sharedWtIds.length > 0) {
    notes.push(`kept worktree ${itemWorktree} (still referenced by ${sharedWtIds.join(", ")})`);
  }
  return { notes, remappedCommits };
}
