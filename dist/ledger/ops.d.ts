import { type ConsolidateInput, type FindMatch, type FindOptions, type Ledger, type LogAttemptInput, type LogResult, type Problem } from "./types.js";
export declare const REQUIRED_TEXT_FIELDS: readonly ["what", "observed"];
export declare const HIGH_ATTEMPT_WARNING_THRESHOLD = 8;
export declare const WAVE_CHANGELOG_PREFIX_RE: RegExp;
export declare const BURIED_FALSIFIED_RE: RegExp;
export interface AttemptHygieneInput {
    targetProblem?: Pick<Problem, "id" | "attempts"> | null;
    name?: string;
    what: string;
    observed?: string;
    verdict?: string;
}
export declare function collectFieldLengthWarnings(fields: Array<[string, string]>): string[];
export declare function collectAttemptHygieneWarnings(input: AttemptHygieneInput): string[];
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
