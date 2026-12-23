import { type SimConfig } from "../config.js";
import { type CommitMetadata } from "../core/git.js";
import { type FindMatch, type Ledger, type Problem, type SummaryOptions } from "./types.js";
export declare const BRIEFING_TITLE = "## SIM Instructions";
export declare const CLI_FALLBACK_LINE = "Use SIM tools, or the `sim` CLI if MCP is unavailable:";
export declare const SUMMARY_TITLE = "## SIM Memory Briefing";
export declare const EXPANDED_HEADING = "### Recorded Problems";
export declare const INDEX_HEADING = "### Problem Index";
export declare const PULL_RULE = "1. Call `summary` at task start and after compaction.";
export declare const DEFAULT_QUEUE_RULE = "Record problems with non-obvious root causes and recurring regressions via `record`: keep one specific root cause per `P#`, never dump unrelated fixes or wave/milestone changelogs into a catch-all `P#` or bundle them in one call, and log failed or reverted hypotheses as separate `verdict: \"falsified\"` attempts. Skip routine fixes, features, and refactors.";
export declare function defaultToolRule(toolsDir?: string, skillsDir?: string): string;
export declare const DEFAULT_TOOL_RULE: string;
export declare const SUMMARY_RULES: string[];
export declare function verdictCounts(problem: Problem): string;
export declare function headerBracket(problem: Problem): string;
export declare function renderExpanded(problem: Problem): string[];
export declare function renderIndex(problem: Problem): string;
export declare function renderStaticPointer(cfg: SimConfig): string;
export interface RenderedSummary {
    text: string;
    mode: "expanded" | "index" | "empty";
    chars: number;
    budget: number;
    shownIds: string[];
}
/**
 * Agent-first pulled briefing of non-archived evaluated problems with render metadata.
 * Sorted deterministically by `updated_at` descending, then `idNum` descending.
 * Renders all visible problems in full if within `budget`; otherwise renders all
 * visible problems as 1-line index entries with a brief note.
 */
export declare function renderSummaryDetailed(ledger: Ledger, cfg: SimConfig, options?: SummaryOptions): RenderedSummary;
/**
 * Agent-first pulled briefing of non-archived evaluated problems.
 */
export declare function renderSummary(ledger: Ledger, cfg: SimConfig, options?: SummaryOptions): string;
export interface RenderShowOptions {
    commitMetadata?: ReadonlyMap<string, CommitMetadata>;
}
export declare function renderShow(_ledger: Ledger, problem: Problem, options?: RenderShowOptions): string;
export declare function renderFind(results: FindMatch[]): string;
