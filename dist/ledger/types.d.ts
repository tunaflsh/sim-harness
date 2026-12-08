export declare const LEDGER_VERSION = 1;
export declare const VERDICTS: readonly ["falsified", "partial", "fixed", "regressed"];
export type Verdict = (typeof VERDICTS)[number];
export declare const REQUIRED_TEXT_FIELDS: readonly ["what", "observed"];
export declare const SOFT_LIMIT_CHARS = 280;
export declare const BRIEFING_FIELD_LIMIT = 240;
export declare const VERDICT_MARK: Record<Verdict, string>;
export interface Attempt {
    attempt: number;
    what: string;
    predicted?: string;
    observed: string;
    verdict: Verdict;
    reverted: boolean;
    files: string[];
    evidence: string[];
    harness: string;
    model: string;
    timestamp: string;
    origin?: string;
}
export interface Problem {
    id: string;
    name: string;
    archived: boolean;
    tags: string[];
    opened_at: string;
    updated_at: string;
    attempts: Attempt[];
    aka?: string[];
    supersedes?: string[];
    superseded_by?: string;
}
export interface Ledger {
    version: number;
    project: string;
    next_id: number;
    problems: Problem[];
}
export interface LogAttemptInput {
    what: string;
    observed: string;
    verdict: string;
    predicted?: string;
    pid?: string;
    name?: string;
    reopen?: boolean;
    reverted?: boolean;
    files?: string[];
    evidence?: string[];
    tags?: string[];
    harness?: string;
    model?: string;
    timestamp?: string;
    now?: string;
}
export interface LogResult {
    problem: Problem;
    attempt: Attempt;
    created: boolean;
    reopened: boolean;
    warnings: string[];
}
export interface ConsolidateInput {
    sources: string[];
    name: string;
    tags?: string[];
    now?: string;
}
export interface SummaryOptions {
    tags?: string[];
    budget?: number;
    pendingLines?: string[];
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
export declare function isVerdict(value: unknown): value is Verdict;
