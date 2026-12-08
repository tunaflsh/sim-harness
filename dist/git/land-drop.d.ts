import { type PromoteGitActionOptions, type PromoteGitActionResult } from "./types.js";
export declare function dropCommitsFromWorktree(params: {
    targetDir: string;
    simRelPrefix: string;
    qid: string;
    baseCommit: string;
    tipCommit: string;
    rangeLabel: string;
    otherPending: PromoteGitActionOptions["otherPending"];
}): {
    notes: string[];
    remappedCommits: Map<string, {
        base_commit?: string;
        tip_commit?: string;
    }>;
};
/**
 * Execute Git state management for `promote` (accepting or dismissing a queued `Q#` entry):
 * - `"land"`: cherry-picks unlanded `base_commit..tip_commit` onto the primary worktree
 *   (`git cherry-pick`), reporting cherry-pick conflicts cleanly (leaving `Q#` queued and the
 *   conflict state intact for the agent), then cleans up unshared linked worktrees and branches.
 * - `"drop"`: removes unshared linked worktrees/branches without landing, or removes commits for real
 *   via `git reset --hard <base>` (if at `HEAD`) / `git rebase --onto <base> <tip>` (remapping later
 *   pending `Q#` entries, and reporting rebase conflicts if any).
 */
export declare function applyPromoteGitAction(options: PromoteGitActionOptions): PromoteGitActionResult;
