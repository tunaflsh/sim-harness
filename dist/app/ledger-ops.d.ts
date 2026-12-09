import type { Problem } from "../ledger/types.js";
export interface ExecuteArchiveOptions {
    simRoot: string;
    id: string;
    archived: boolean;
}
export interface ArchiveResult {
    problem: Problem;
    changed: boolean;
    state: "archived" | "unarchived";
    gitNote: string | null;
}
export declare function executeArchive(options: ExecuteArchiveOptions): Promise<ArchiveResult>;
export interface ExecuteConsolidateOptions {
    simRoot: string;
    sources: string[];
    name: string;
    tags?: string[];
}
export interface ConsolidateResult {
    created: Problem;
    sources: string[];
    summaryLine: string;
    gitNote: string | null;
}
export declare function executeConsolidate(options: ExecuteConsolidateOptions): Promise<ConsolidateResult>;
