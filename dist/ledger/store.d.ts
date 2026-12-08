import { type Ledger, type Problem } from "./types.js";
export declare const LEDGER_FILE = "ledger.json";
export declare function ledgerPath(root: string): string;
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
export declare function resolveId(ledger: Ledger, pid: unknown): string;
export declare function getProblem(ledger: Ledger, pid: unknown): Problem;
export declare function problemMatchesName(p: Problem, key: string): boolean;
export declare function findByName(ledger: Ledger, name: string): Problem | null;
