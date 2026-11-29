import { type SimConfig } from "./config.js";
import type { ToolReport } from "./tool-gate.js";
export declare const LEDGER_VERSION = 1;
export declare const VERDICTS: readonly ["falsified", "partial", "fixed", "regressed"];
export type Verdict = (typeof VERDICTS)[number];
export declare const TEXT_FIELDS: readonly ["hypothesis", "change", "predicted", "observed"];
export declare const SOFT_LIMIT_CHARS = 280;
export declare const BRIEFING_FIELD_LIMIT = 240;
export declare const OVERFLOW_MAX_ATTEMPTS = 5;
export declare const VERDICT_MARK: Record<Verdict, string>;
export declare const BRIEFING_TITLE = "## SIM Memory & Project Tools (managed by sim-harness \u2014 do not hand-edit)";
export declare const EXPANDED_HEADING = "### Evaluated Problems (DO NOT REPEAT falsified attempts; guard fixed ones from regression)";
export declare const INDEX_HEADING = "### Other Tracked Problems (index \u2014 run `sim show <P#>` before editing)";
export declare const PULL_RULE: string;
export interface Attempt {
    attempt: number;
    hypothesis: string;
    change: string;
    predicted: string;
    observed: string;
    verdict: Verdict;
    reverted: boolean;
    files: string[];
    evidence: string[];
    harness: string;
    model: string;
    timestamp: string;
    distilled?: boolean;
    origin?: string;
}
export interface Problem {
    id: string;
    name: string;
    archived: boolean;
    tags: string[];
    meta: Record<string, string>;
    ruled_out: string[];
    opened_at: string;
    updated_at: string;
    attempts: Attempt[];
    aka?: string[];
}
export interface Ledger {
    version: number;
    project: string;
    next_id: number;
    aliases: Record<string, string>;
    problems: Problem[];
    [key: string]: unknown;
}
export interface LogAttemptInput {
    hypothesis: string;
    change: string;
    predicted: string;
    observed: string;
    verdict: string;
    pid?: string;
    name?: string;
    reopen?: boolean;
    reverted?: boolean;
    files?: string[];
    evidence?: string[];
    tags?: string[];
    meta?: Record<string, string> | string[];
    harness?: string;
    model?: string;
    metaFields?: string[];
    now?: string;
}
export interface LogResult {
    problem: Problem;
    attempt: Attempt;
    created: boolean;
    reopened: boolean;
    resolvedFrom: string | null;
    warnings: string[];
}
export interface SummaryOptions {
    focus?: string[];
    tags?: string[];
    budget?: number;
    maxChars?: number;
}
export interface FindOptions {
    tags?: string[];
    verdicts?: string[];
    includeArchived?: boolean;
}
export interface FindMatch {
    problem: Problem;
    attempts: Attempt[];
}
export interface ImportOptions {
    archiveResolved?: boolean;
    metaFields?: string[];
    now?: string;
}
export interface ImportResult {
    ledger: Ledger;
    problems_created: number;
    problems_updated: number;
    attempts_added: number;
    attempts_skipped: number;
    ruled_out_added: number;
    ruled_out_skipped: number;
    archived_count: number;
    warnings: string[];
    problem_ids: string[];
}
export declare function nowIso(): string;
/**
 * Deterministic dedup key: lowercase, strip non-alphanumeric punctuation,
 * collapse whitespace.
 */
export declare function normalizeName(name: string): string;
export declare function canonicalId(text: unknown): string;
export declare function idNum(pid: string): number;
export declare function newLedger(project?: string): Ledger;
export declare function normalizeLedger(data: unknown): Ledger;
export declare function loadLedger(root: string): Ledger;
export declare function saveLedger(root: string, ledger: Ledger): void;
export declare function resolveAliasChain(ledger: Ledger, pid: string): string;
export declare function resolveId(ledger: Ledger, pid: unknown): string;
export declare function getProblem(ledger: Ledger, pid: unknown): Problem;
export declare function findByName(ledger: Ledger, name: string): Problem | null;
export declare function aliasesOf(ledger: Ledger, pid: string): string[];
/**
 * Record one *evaluated* attempt. Problems are created only here (never unattempted).
 * Logging against an archived problem fails with a clear hint unless `reopen: true`.
 */
export declare function logAttempt(ledger: Ledger, input: LogAttemptInput): LogResult;
export declare function ruleOut(ledger: Ledger, pid: string, text: string, now?: string): {
    problem: Problem;
    added: boolean;
};
export declare function setArchived(ledger: Ledger, pid: string, archived: boolean, now?: string): {
    problem: Problem;
    changed: boolean;
};
export declare function archiveProblem(ledger: Ledger, pid: string, now?: string): {
    problem: Problem;
    changed: boolean;
};
export declare function unarchiveProblem(ledger: Ledger, pid: string, now?: string): {
    problem: Problem;
    changed: boolean;
};
export declare function merge(ledger: Ledger, src: string, dst: string, now?: string): Problem;
/**
 * Atomically validate, deduplicate, and bulk-import problems, attempts, and
 * `ruled_out[]` rollups. Operates on a clone of `ledger`; throws `SimError`
 * before any partial mutation if any entry is invalid.
 */
export declare function importBatch(ledger: Ledger, rawBatch: unknown, options?: ImportOptions): ImportResult;
export declare function find(ledger: Ledger, query?: string, options?: FindOptions): FindMatch[];
export declare function verdictCounts(problem: Problem): string;
export declare function headerBracket(problem: Problem): string;
export declare function renderExpanded(problem: Problem, maxAttempts?: number | null): string[];
export declare function renderIndex(problem: Problem): string;
export interface ToolSummaryLike {
    registered: Array<{
        path: string;
        description: string;
        skill_path: string;
    }>;
    failing: Array<{
        path: string;
        problem: string;
        skill_path: string;
    }>;
}
/**
 * Agent-first briefing. All non-archived problems are ranked equally by:
 *   `--focus` -> `--tag` -> most recently updated (`updated_at`) -> highest id.
 * Full push if it fits `budget`; otherwise Push-Index + Pull-Detail compression.
 * When `maxChars === 0`, renders a 100% static pointer-only block (no dynamic counts)
 * so synced instruction files stay untouched after `sim init` (preserving LLM prompt cache).
 * When `maxChars > 0`, renders the *pushed* snapshot (with PULL_RULE + hard cap).
 */
export declare function renderSummary(ledger: Ledger, cfg: SimConfig, tools?: ToolReport | ToolSummaryLike | null, options?: SummaryOptions): string;
export declare function renderShow(ledger: Ledger, problem: Problem): string;
export declare function renderFind(results: FindMatch[]): string;
