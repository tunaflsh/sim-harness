import * as path from "node:path";

import { detectGitWorktree, type GitWorktreeInfo } from "../core/git.js";
import { withFileLock, type LockOptions } from "../core/lock.js";
import { isInitialized, LOCK_FILE, lockPath, SIM_DIR } from "./constants.js";

export type { GitWorktreeInfo };

export interface SimRoots {
  /** Canonical project root owning `.sim/` (resolved to primary worktree when inside a linked worktree). */
  simRoot: string;
  /** Working-tree project root corresponding to the caller's worktree (for tools/skills/git checks). */
  worktreeRoot: string;
}

function findLocalProjectRoot(start: string, stopAt?: string): string | null {
  let cur = path.resolve(start);
  const stop = stopAt ? path.resolve(stopAt) : null;
  while (true) {
    if (isInitialized(cur)) {
      return cur;
    }
    if (stop && cur === stop) {
      return null;
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      return null;
    }
    cur = parent;
  }
}

/**
 * Resolve both the canonical `.sim/` root (`simRoot`, always in the primary Git worktree when
 * called from a linked worktree) and the caller's corresponding working-tree root (`worktreeRoot`).
 */
export function resolveSimRoots(start?: string): SimRoots | null {
  const startDir = path.resolve(start || process.cwd());
  const wt = detectGitWorktree(startDir);
  if (wt?.isLinked) {
    const rel = path.relative(wt.worktreeTop, startDir);
    const mappedStart = rel ? path.join(wt.primaryTop, rel) : wt.primaryTop;
    const primarySimRoot = findLocalProjectRoot(mappedStart, wt.primaryTop);
    if (primarySimRoot) {
      const subRel = path.relative(wt.primaryTop, primarySimRoot);
      const worktreeRoot = subRel ? path.join(wt.worktreeTop, subRel) : wt.worktreeTop;
      return { simRoot: primarySimRoot, worktreeRoot };
    }
    return null;
  }
  const local = findLocalProjectRoot(startDir);
  return local ? { simRoot: local, worktreeRoot: local } : null;
}

/**
 * Exclusive advisory lockfile (`.sim/.lock`) guarding read-modify-write cycles
 * of `.sim/ledger.json`, `.sim/config.json`, and synced instruction files.
 */
export function withProjectLock<T>(
  root: string,
  fn: () => T | Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  return withFileLock(lockPath(root), fn, {
    ...options,
    displayLabel: `${SIM_DIR}/${LOCK_FILE}`,
  });
}
