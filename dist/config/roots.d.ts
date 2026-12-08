import { type GitWorktreeInfo } from "../core/git.js";
import { type LockOptions } from "../core/lock.js";
export type { GitWorktreeInfo };
export interface SimRoots {
    /** Canonical project root owning `.sim/` (resolved to primary worktree when inside a linked worktree). */
    simRoot: string;
    /** Working-tree project root corresponding to the caller's worktree (for tools/skills/git checks). */
    worktreeRoot: string;
}
/**
 * Resolve both the canonical `.sim/` root (`simRoot`, always in the primary Git worktree when
 * called from a linked worktree) and the caller's corresponding working-tree root (`worktreeRoot`).
 */
export declare function resolveSimRoots(start?: string): SimRoots | null;
/**
 * Exclusive advisory lockfile (`.sim/.lock`) guarding read-modify-write cycles
 * of `.sim/ledger.json`, `.sim/config.json`, and synced instruction files.
 */
export declare function withProjectLock<T>(root: string, fn: () => T | Promise<T>, options?: LockOptions): Promise<T>;
