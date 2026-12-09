import { type ProposalBatchStatus } from "../git/propose.js";
import { type ProposalBatch } from "../proposals.js";
export interface ExecuteProposePrepareOptions {
    simRoot: string;
    callingDir: string;
    count?: number;
    slug?: string;
    baseDir?: string;
    goal?: string;
    criteria?: string[];
    baseline?: string;
    evalCmd?: string;
    setupCmd?: string;
    now?: string;
}
export interface ProposePrepareResult {
    batch: ProposalBatch;
    text: string;
    json: {
        batch: ProposalBatch;
    };
}
export interface ExecuteProposeStatusOptions {
    simRoot: string;
    batchId?: string;
}
export interface ProposeStatusResult {
    batches: ProposalBatchStatus[];
    text: string;
    json: {
        batches: ProposalBatchStatus[];
    };
}
export interface ExecuteProposeSelectOptions {
    simRoot: string;
    batchId?: string;
}
export interface ProposeSelectCandidate {
    id: string;
    slot: number;
    branch: string;
    worktree: string;
    base_commit?: string;
    tip_commit?: string;
    what: string;
    predicted?: string;
    files: string[];
    verdict?: string;
    ready: boolean;
    issues: string[];
    diff_stat: string;
}
export interface ProposeSelectUnqueuedSlot {
    index: number;
    branch: string;
    worktree: string;
    issues: string[];
}
export interface ProposeSelectBrief {
    batch_id: string;
    slug: string;
    base_commit: string;
    goal?: string;
    criteria?: string[];
    baseline?: string;
    eval_cmd?: string;
    candidates: ProposeSelectCandidate[];
    unqueued_slots: ProposeSelectUnqueuedSlot[];
}
export interface ProposeSelectResult {
    brief: ProposeSelectBrief;
    text: string;
    json: {
        brief: ProposeSelectBrief;
    };
}
export interface ExecuteProposeCleanupOptions {
    simRoot: string;
    callingDir: string;
    batchId?: string;
    force?: boolean;
}
export interface ProposeCleanupBatchSummary {
    batch_id: string;
    removed_batch: boolean;
    cleaned_slots: number[];
    refused_slots: Array<{
        index: number;
        branch: string;
        queue_ids: string[];
    }>;
    notes: string[];
}
export interface ProposeCleanupResult {
    batches: ProposeCleanupBatchSummary[];
    text: string;
    json: {
        batches: ProposeCleanupBatchSummary[];
    };
}
export declare function renderProposalDispatchPlan(batch: ProposalBatch): string;
export declare function renderProposalStatus(batches: ProposalBatchStatus[]): string;
export declare function renderProposalSelectBrief(brief: ProposeSelectBrief): string;
export declare function executeProposePrepare(options: ExecuteProposePrepareOptions): Promise<ProposePrepareResult>;
export declare function executeProposeStatus(options: ExecuteProposeStatusOptions): ProposeStatusResult;
export declare function executeProposeSelect(options: ExecuteProposeSelectOptions): ProposeSelectResult;
export declare function executeProposeCleanup(options: ExecuteProposeCleanupOptions): Promise<ProposeCleanupResult>;
