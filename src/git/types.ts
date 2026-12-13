import { SimError } from "../core/errors.js";

export const ON_PUSHED_MODES = ["revert", "rewrite"] as const;
export type OnPushedMode = (typeof ON_PUSHED_MODES)[number];

export interface QueueGitProvenance {
  worktree?: string;
  branch?: string;
  base_commit?: string;
  tip_commit?: string;
}

export interface PendingPromoteOverrides {
  problem_id?: string;
  name?: string;
  observed?: string;
  verdict?: string;
  reverted?: boolean;
  tags?: string[];
}

export interface PendingGitOp {
  kind: "cherry-pick" | "rebase" | "revert";
  target_dir: string;
  head_before: string;
  base_commit?: string;
  tip_commit: string;
  dropped_commits?: string[];
  old_after?: string[];
  dismiss: boolean;
  overrides?: PendingPromoteOverrides;
}

export class PromoteConflictError extends SimError {
  readonly pendingGitOp: PendingGitOp;
  constructor(message: string, pendingGitOp: PendingGitOp) {
    super(message);
    this.name = "PromoteConflictError";
    this.pendingGitOp = pendingGitOp;
  }
}

export class OnPushedGuardError extends SimError {
  constructor(message: string) {
    super(message);
    this.name = "OnPushedGuardError";
  }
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
  /** Explicit strategy when dropping commits already pushed to `@{upstream}`: `"revert"` (non-rewriting) or `"rewrite"` (reset/rebase). */
  onPushed?: OnPushedMode;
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
  remappedCommits?: Map<string, { base_commit?: string; tip_commit?: string }>;
  /** Exact landed primary commit SHA(s) in chronological order (oldest -> newest) for non-reverted promotes. */
  landedCommits?: string[];
}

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
