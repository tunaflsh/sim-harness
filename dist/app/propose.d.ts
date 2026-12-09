import { type ProposalBatchStatus } from "../git/propose.js";
import { type ProposalBatch } from "../proposals.js";
import { type PromoteMessageStyle, type PromoteQueueResult } from "./queue-promote.js";
export interface ExecuteProposePrepareOptions {
    simRoot: string;
    callingDir: string;
    goal: string;
    count?: number;
    baseDir?: string;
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
export interface SelectFalsifiedEntry {
    id: string;
    observed: string;
}
export interface ExecuteSelectOptions {
    simRoot: string;
    callingDir: string;
    batchId?: string;
    winner?: string;
    verdict?: string;
    observed?: string;
    dismissAll?: boolean;
    falsified?: SelectFalsifiedEntry[];
    env?: NodeJS.ProcessEnv;
    style?: PromoteMessageStyle;
}
export interface SelectResult {
    batch_id: string;
    promoted?: PromoteQueueResult;
    falsified: PromoteQueueResult[];
    dismissed: PromoteQueueResult[];
    cleaned_orphan_slots: number[];
    notes: string[];
    text: string;
    json: {
        batch_id: string;
        winner?: string;
        promoted_problem_id?: string;
        falsified: string[];
        dismissed: string[];
        cleaned_orphan_slots: number[];
        notes: string[];
    };
}
export declare function renderProposalDispatchPlan(batch: ProposalBatch): string;
export declare function renderProposalStatus(batches: ProposalBatchStatus[]): string;
export declare function executeProposePrepare(options: ExecuteProposePrepareOptions): Promise<ProposePrepareResult>;
export declare function executeProposeStatus(options: ExecuteProposeStatusOptions): ProposeStatusResult;
export declare function executeSelect(options: ExecuteSelectOptions): Promise<SelectResult>;
