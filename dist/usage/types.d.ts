export declare const USAGE_FILE = "usage.jsonl";
export declare const USAGE_ROTATE_MAX_BYTES: number;
export declare const USAGE_ROTATE_KEEP_BYTES: number;
export declare const USAGE_QUERY_MAX_CHARS = 120;
export declare const USAGE_ERROR_MAX_CHARS = 160;
export declare const USAGE_MAX_IDS_PER_EVENT = 200;
export declare const USAGE_CHANNELS: readonly ["mcp", "dsh", "cli"];
export type UsageChannel = (typeof USAGE_CHANNELS)[number];
export declare const USAGE_TOOL_NAMES: readonly ["summary", "find", "check_tools", "record", "queue", "promote", "propose", "select", "archive", "consolidate", "init"];
export type UsageToolName = (typeof USAGE_TOOL_NAMES)[number];
export type SummaryRenderMode = "expanded" | "index" | "empty";
export interface UsageEventMeta {
    mode?: SummaryRenderMode;
    chars?: number;
    budget?: number;
    shown_ids?: string[];
    include_queue?: boolean;
    tags?: string[];
    find_mode?: "id" | "search";
    lookup_ids?: string[];
    matched_ids?: string[];
    query?: string;
    match_count?: number;
    problem_ids?: string[];
    outcome?: string;
    backfill?: boolean;
}
export interface UsageEvent extends UsageEventMeta {
    ts: string;
    tool: UsageToolName;
    channel: UsageChannel;
    ok: boolean;
    duration_ms: number;
    linked_worktree?: boolean;
    error_code?: string;
    error?: string;
}
export interface ToolUsageBucket {
    calls: number;
    errors: number;
    avg_duration_ms: number;
}
export interface ZeroMatchQueryStat {
    query: string;
    count: number;
}
export interface SummaryHealthStats {
    pulls: number;
    expanded_count: number;
    index_overflow_count: number;
    empty_count: number;
    overflow_rate: number;
    avg_chars: number;
    max_chars: number;
    budget_chars: number;
    budget_utilization: number;
}
export interface SearchHealthStats {
    searches: number;
    zero_match_count: number;
    zero_match_rate: number;
    top_zero_match_queries: ZeroMatchQueryStat[];
}
export interface ProblemRelevanceStats {
    id: string;
    name: string;
    archived: boolean;
    tags: string[];
    attempts: number;
    summary_impressions: number;
    id_lookups: number;
    search_hits: number;
    updates: number;
    last_seen: string | null;
    never_accessed: boolean;
    stale: boolean;
}
export interface UsageStatsReport {
    window_days: number | null;
    total_calls: number;
    errors: number;
    error_rate: number;
    avg_duration_ms: number;
    linked_worktree_calls: number;
    malformed_lines: number;
    by_channel: Record<UsageChannel, number>;
    by_tool: Record<string, ToolUsageBucket>;
    summary_health: SummaryHealthStats;
    search_health: SearchHealthStats;
    active_problems_count: number;
    archived_problems_count: number;
    problems: ProblemRelevanceStats[];
    never_accessed: string[];
    stale_problems: string[];
}
