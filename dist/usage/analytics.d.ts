import type { UsageStatsReport } from "./types.js";
export interface ComputeUsageStatsOptions {
    days?: number;
    includeArchived?: boolean;
    nowMs?: number;
}
export declare function computeUsageStats(simRoot: string, options?: ComputeUsageStatsOptions): UsageStatsReport;
export declare function renderUsageStats(report: UsageStatsReport): string;
