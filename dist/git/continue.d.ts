import { type ContinuePromoteGitOptions, type ContinuePromoteGitResult, type PendingGitOp } from "./types.js";
export declare function continueGitConflictOp(params: {
    targetDir: string;
    qid: string;
    pendingOp: PendingGitOp;
    inProgress: boolean;
    gitSubcommand: "cherry-pick" | "rebase";
    conflictTitle: string;
    abortCmd: string;
    isAborted: () => boolean;
}): {
    aborted: boolean;
};
/**
 * Resume an interrupted cherry-pick or rebase conflict for `promote --continue` (`continue: true`):
 * - If git is still paused on the conflict, runs `git cherry-pick --continue` / `git rebase --continue`
 *   (throwing `PromoteConflictError` again if a subsequent commit in a multi-commit range also conflicts).
 * - If the user aborted (`git cherry-pick --abort` / `git rebase --abort`), returns `{ aborted: true }`
 *   so callers can clear `pending_git_op` and report cleanly.
 * - Once complete, finishes linked worktree/branch cleanup (for cherry-pick) or remaps stacked `Q#`
 *   commits (for rebase).
 */
export declare function continuePromoteGitAction(options: ContinuePromoteGitOptions): ContinuePromoteGitResult;
