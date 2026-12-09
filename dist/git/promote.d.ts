import { type SimConfig } from "../config.js";
import { type ContinuePromoteGitOptions, type ContinuePromoteGitResult, type PromoteGitActionOptions, type PromoteGitActionResult } from "./types.js";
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
/**
 * Automatically stage and commit only `.sim/ledger.json` when `vcs_mode === "tracked"`
 * inside an initialized Git repository with an existing `HEAD`.
 * Uses `git commit --only` so unrelated staged files and transient `.sim/queue.json` are never swept in.
 */
export declare function commitLedgerIfTracked(simRoot: string, cfg: SimConfig, message: string): string | null;
