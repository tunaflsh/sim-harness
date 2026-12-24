import { type SimConfig, type SimRoots } from "../config.js";
import type { Problem } from "../ledger/types.js";
import { type QueueItem } from "../queue.js";
import type { ToolReport, ToolReportDict } from "../tool-gate/types.js";
import type { SummaryRenderMode, UsageChannel } from "../usage/types.js";
export interface ExecuteSummaryOptions {
    simRoot: string;
    budget?: number;
    includeQueue?: boolean;
}
export interface SummaryResult {
    text: string;
    mode: SummaryRenderMode;
    chars: number;
    budget: number;
    shownIds: string[];
}
export declare function executeSummary(options: ExecuteSummaryOptions): SummaryResult;
export interface ExecuteMultiSummaryOptions {
    simRoots: string[];
    budget?: number;
    includeQueue?: boolean;
}
export interface MultiSummaryWorkspaceResult extends SummaryResult {
    simRoot: string;
}
export interface MultiSummaryResult {
    text: string;
    workspaces: MultiSummaryWorkspaceResult[];
}
export declare function executeMultiSummary(options: ExecuteMultiSummaryOptions): MultiSummaryResult;
export declare function recordExtraSummaryUsage(allRoots: SimRoots[], workspaces: MultiSummaryWorkspaceResult[], channel: UsageChannel, includeQueue: boolean, durationMs: number): void;
export interface ExecuteFindOptions {
    simRoot: string;
    ids?: string[];
    query?: string;
    verdicts?: string[];
    includeArchived?: boolean;
}
export type FindResult = {
    mode: "id";
    text: string;
    json: Problem | QueueItem | Array<Problem | QueueItem>;
    matchCount: number;
    lookupIds: string[];
} | {
    mode: "search";
    text: string;
    json: Array<{
        problem: Problem;
        matched_attempts: number[];
    }>;
    matchCount: number;
    matchedIds: string[];
};
export declare function executeFind(options: ExecuteFindOptions): FindResult;
export interface ExecuteCheckToolsOptions {
    simRoot: string;
    worktreeRoot: string;
    staged?: boolean;
    strict?: boolean;
}
export interface CheckToolsResult {
    config: SimConfig;
    report: ToolReport;
    failed: boolean;
    text: string;
    json: ToolReportDict;
}
export declare function executeCheckTools(options: ExecuteCheckToolsOptions): CheckToolsResult;
