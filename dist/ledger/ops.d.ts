import { type ConsolidateInput, type FindMatch, type FindOptions, type Ledger, type LogAttemptInput, type LogResult, type Problem } from "./types.js";
export declare const REQUIRED_TEXT_FIELDS: readonly ["what", "observed"];
export declare function collectFieldLengthWarnings(fields: Array<[string, string]>): string[];
/**
 * Record one *evaluated* attempt. Problems are created only here (never unattempted).
 * Logging against an archived problem fails with a clear hint unless `reopen: true`.
 */
export declare function logAttempt(ledger: Ledger, input: LogAttemptInput): LogResult;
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
/**
 * Non-destructively generalize or re-scope one or more existing problems into a new active problem.
 * All source attempts and metadata are merged deterministically; source problems remain intact on
 * disk, marked `archived: true` with `superseded_by` pointing to the new problem.
 */
export declare function consolidateProblems(ledger: Ledger, input: ConsolidateInput): Problem;
export declare function find(ledger: Ledger, query?: string, options?: FindOptions): FindMatch[];
