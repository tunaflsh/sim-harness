import type { QueueGitProvenance } from "./types.js";
/**
 * Validate and normalize `commits` passed to `queue`.
 * Inside a Git repository, resolves every revision via `git rev-parse --verify <rev>^{commit}`
 * to its full lowercase SHA, deduplicating while preserving order.
 * Outside a Git repository, accepts valid hex commit hashes (7..64 chars).
 */
export declare function resolveQueueCommits(callingDir: string, rawCommits?: string[]): string[];
/**
 * Capture read-only git provenance (`worktree`, `branch`, `base_commit`, `tip_commit`)
 * for a queued attempt from the caller's working directory.
 * - Explicit `baseCommit` / `tipCommit` values are verified against git.
 * - When `baseCommit` is omitted, auto-chains from the closest ancestor pending `Q#` in the
 *   same worktree (falling back to worktree fork point / upstream / default branch / `HEAD~1`).
 * - Verifies `base_commit` is an ancestor of `tip_commit` and rejects merge commits in `base..tip`.
 */
export declare function resolveQueueGitProvenance(callingDir: string, explicit?: {
    baseCommit?: string;
    tipCommit?: string;
}, existingPending?: Array<{
    id: string;
    worktree?: string;
    tip_commit?: string;
}>, simRoot?: string): QueueGitProvenance;
