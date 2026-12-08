import { type PendingGitOp } from "../git/types.js";
import { type Verdict } from "../ledger/types.js";
export declare const QUEUE_VERSION = 1;
export declare const PENDING_QUEUE_HEADING = "### Pending Queue (awaiting coordinator review / feedback)";
export interface QueueItem {
    id: string;
    problem_id?: string;
    name?: string;
    what: string;
    predicted?: string;
    observed?: string;
    verdict?: Verdict;
    reverted?: boolean;
    reopen?: boolean;
    files: string[];
    evidence: string[];
    tags: string[];
    harness: string;
    model: string;
    timestamp: string;
    worktree?: string;
    branch?: string;
    base_commit?: string;
    tip_commit?: string;
    pending_git_op?: PendingGitOp;
}
export interface Queue {
    version: number;
    next_id: number;
    items: QueueItem[];
}
export interface EnqueueInput {
    pid?: string;
    name?: string;
    what: string;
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
    now?: string;
    worktree?: string;
    branch?: string;
    base_commit?: string;
    tip_commit?: string;
    pending_git_op?: PendingGitOp;
}
export interface EnqueueResult {
    item: QueueItem;
    warnings: string[];
}
