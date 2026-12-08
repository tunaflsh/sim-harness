export declare const VERSION = "1.0.0";
export declare const SIM_DIR = ".sim";
export declare const CONFIG_FILE = "config.json";
export declare const LEDGER_FILE = "ledger.json";
export declare const QUEUE_FILE = "queue.json";
export declare const LOCK_FILE = ".lock";
export declare const CONFIG_VERSION = 1;
export declare const TOOL_GATE_MODES: readonly ["enforce", "warn", "off"];
export declare const VCS_MODES: readonly ["tracked", "local"];
export type ToolGateMode = (typeof TOOL_GATE_MODES)[number];
export type VcsMode = (typeof VCS_MODES)[number];
export interface SimConfig {
    version: number;
    project: string;
    tools_dir: string;
    skills_dir: string;
    tool_gate_mode: ToolGateMode;
    tools_ignore: string[];
    summary_budget_chars: number;
    vcs_mode: VcsMode;
    sync_targets: string[];
}
export declare const DEFAULT_SYNC_TARGETS: string[];
export declare const DEFAULT_CONFIG: SimConfig;
export declare class SimError extends Error {
    constructor(message: string);
}
export declare function simDir(root: string): string;
export declare function configPath(root: string): string;
export declare function ledgerPath(root: string): string;
export declare function queuePath(root: string): string;
export declare function lockPath(root: string): string;
export interface GitWorktreeInfo {
    worktreeTop: string;
    primaryTop: string;
    isLinked: boolean;
}
export interface SimRoots {
    /** Canonical project root owning `.sim/` (resolved to primary worktree when inside a linked worktree). */
    simRoot: string;
    /** Working-tree project root corresponding to the caller's worktree (for tools/skills/git checks). */
    worktreeRoot: string;
}
export declare function isInitialized(root: string): boolean;
/**
 * Pure-fs detection of whether `start` lies inside a Git worktree, and if linked,
 * which primary worktree owns `.git/`. Returns `null` outside Git repos or for bare-only common dirs.
 */
export declare function detectGitWorktree(start?: string): GitWorktreeInfo | null;
/**
 * Resolve both the canonical `.sim/` root (`simRoot`, always in the primary Git worktree when
 * called from a linked worktree) and the caller's corresponding working-tree root (`worktreeRoot`).
 */
export declare function resolveSimRoots(start?: string): SimRoots | null;
export declare function findProjectRoot(start?: string): string | null;
export interface QueueGitProvenance {
    worktree?: string;
    branch?: string;
    base_commit?: string;
    tip_commit?: string;
}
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
}>): QueueGitProvenance;
export interface PendingPromoteOverrides {
    problem_id?: string;
    name?: string;
    what?: string;
    predicted?: string;
    observed?: string;
    verdict?: string;
    reverted?: boolean;
    reopen?: boolean;
    files?: string[];
    evidence?: string[];
    tags?: string[];
    harness?: string;
    model?: string;
    timestamp?: string;
}
export interface PendingGitOp {
    kind: "cherry-pick" | "rebase";
    target_dir: string;
    head_before: string;
    base_commit?: string;
    tip_commit: string;
    dropped_commits?: string[];
    old_after?: string[];
    mode: "land" | "drop";
    dismiss: boolean;
    overrides?: PendingPromoteOverrides;
}
export declare class PromoteConflictError extends SimError {
    readonly pendingGitOp: PendingGitOp;
    constructor(message: string, pendingGitOp: PendingGitOp);
}
export interface PromoteGitActionOptions {
    /** Primary project root owning `.sim/`. */
    simRoot: string;
    /** Queue entry ID (`Q#`), used in status and conflict messages. */
    qid: string;
    /** Recorded git provenance on the queued entry. */
    provenance: QueueGitProvenance;
    /** `"land"` merges unmerged commits into primary; `"drop"` removes linked worktree/branch or removes commits via reset/rebase. */
    mode: "land" | "drop";
    /** Other pending queue items (excluding this one) to avoid removing shared worktrees/branches and to remap commits after rebase. */
    otherPending: Array<{
        id: string;
        worktree?: string;
        branch?: string;
        base_commit?: string;
        tip_commit?: string;
    }>;
}
export interface PromoteGitActionResult {
    notes: string[];
    /** Updated `base_commit` / `tip_commit` for remaining pending queue items remapped by a rebase. */
    remappedCommits?: Map<string, {
        base_commit?: string;
        tip_commit?: string;
    }>;
}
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
export interface ContinuePromoteGitOptions {
    simRoot: string;
    qid: string;
    provenance: QueueGitProvenance;
    pendingOp: PendingGitOp;
    otherPending: PromoteGitActionOptions["otherPending"];
}
export interface ContinuePromoteGitResult extends PromoteGitActionResult {
    aborted?: boolean;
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
export declare function continuePromoteGitAction(options: ContinuePromoteGitOptions): ContinuePromoteGitResult;
/**
 * Resolve symlinks for the deepest existing ancestor of `targetPath` and join
 * the remaining segments, even when the target file does not exist yet.
 */
export declare function realpathSafe(targetPath: string): string;
export declare function safeRelpath(root: string, rel: string, what?: string): string;
export declare function atomicWrite(filePath: string, text: string): void;
export declare function readJson(filePath: string): unknown;
export declare function writeJson(filePath: string, data: unknown): void;
export interface LockOptions {
    timeoutMs?: number;
    staleMs?: number;
    retryMinMs?: number;
    retryMaxMs?: number;
}
/**
 * Exclusive advisory lockfile (`.sim/.lock`) guarding read-modify-write cycles
 * of `.sim/ledger.json`, `.sim/config.json`, and synced instruction files.
 * Includes jittered retry, timeout, and race-safe stale-lock recovery.
 */
export declare function withProjectLock<T>(root: string, fn: () => T | Promise<T>, options?: LockOptions): Promise<T>;
export declare function defaultConfig(project?: string): SimConfig;
export declare function validateConfig(cfg: unknown): SimConfig;
export declare function loadConfig(root: string): SimConfig;
export declare function writeConfig(root: string, cfg: unknown): SimConfig;
