import { type UsageChannel, type UsageEvent, type UsageEventMeta, type UsageToolName } from "./types.js";
export declare function clearUsageExcludeCache(): void;
export declare function usagePath(simRoot: string): string;
export declare function isUsageToolName(value: string): value is UsageToolName;
export declare function extractErrorInfo(err: unknown): {
    error_code: string;
    error: string;
};
export declare function buildUsageEvent(params: {
    tool: UsageToolName;
    channel: UsageChannel;
    ok: boolean;
    durationMs: number;
    linkedWorktree?: boolean;
    errorCode?: string;
    error?: string;
    meta?: UsageEventMeta;
    ts?: string;
}): UsageEvent;
/**
 * Ensure `.sim/usage.jsonl` is excluded in `.git/info/exclude` for tracked repos,
 * including pre-existing repos upgraded without re-running `sim init`.
 * Uses pure-fs checks with an mtime/size cache so hot paths never spawn `git`.
 */
export declare function ensureUsageExcluded(simRoot: string): void;
export interface RecordUsageOptions {
    maxBytes?: number;
    keepBytes?: number;
}
/**
 * Append a single compact NDJSON event to `<simRoot>/.sim/usage.jsonl`.
 * Strictly best-effort and non-fatal: filesystem errors never disrupt SIM tools.
 */
export declare function recordUsageEvent(simRoot: string, event: UsageEvent, options?: RecordUsageOptions): void;
export interface ReadUsageOptions {
    days?: number;
    nowMs?: number;
}
export interface ReadUsageResult {
    events: UsageEvent[];
    malformedLines: number;
}
export declare function readUsageEvents(simRoot: string, options?: ReadUsageOptions): ReadUsageResult;
export declare function resetUsageLog(simRoot: string): {
    removed: boolean;
};
