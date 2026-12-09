import { type ProposalBatchStatus } from "../git/propose.js";
import { type ProposalBatch } from "../proposals.js";
export interface ExecuteProposePrepareOptions {
    simRoot: string;
    callingDir: string;
    count?: number;
    slug?: string;
    baseDir?: string;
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
export declare function executeProposePrepare(options: ExecuteProposePrepareOptions): Promise<ProposePrepareResult>;
export declare function executeProposeStatus(options: ExecuteProposeStatusOptions): ProposeStatusResult;
export declare function executeProposeCleanup(options: ExecuteProposeCleanupOptions): Promise<ProposeCleanupResult>;
