export declare const LEDGER_VERSION = 1;
export declare const VERDICTS: readonly ["falsified", "partial", "fixed", "regressed"];
export type Verdict = (typeof VERDICTS)[number];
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
    commits?: string[];
    timestamp: string;
    origin?: string;
}
export interface Problem {
    id: string;
    name: string;
    archived: boolean;
    updated_at: string;
    attempts: Attempt[];
    aka?: string[];
    supersedes?: string[];
    superseded_by?: string;
}
export interface Ledger {
    version: number;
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
    reverted?: boolean;
    files?: string[];
    evidence?: string[];
    commits?: string[];
    timestamp?: string;
    now?: string;
}
export interface LogResult {
    problem: Problem;
    attempt: Attempt;
    created: boolean;
    warnings: string[];
}
export interface ConsolidateInput {
    sources: string[];
    name: string;
    now?: string;
}
export interface SummaryOptions {
    budget?: number;
    pendingLines?: string[];
    includeSharedRules?: boolean;
    workspaceHeading?: string;
}
export interface FindOptions {
    verdicts?: string[];
    includeArchived?: boolean;
}
export interface FindMatch {
    problem: Problem;
    attempts: Attempt[];
}
export declare function isVerdict(value: unknown): value is Verdict;
