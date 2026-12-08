import { type SimConfig } from "../config.js";
export declare const START = "<!-- SIM:START -->";
export declare const END = "<!-- SIM:END -->";
export declare const TRUNCATE_BYTES = 24000;
export declare const CONTEXT_TOKEN_LIMIT = 20000;
export declare const CHARS_PER_TOKEN = 4;
export declare function renderBlock(body: string, newline?: string): string;
export declare function extractBlock(text: string): string | null;
export declare function applyFenced(text: string, body: string): string;
export declare function syncTarget(root: string, targetPath: string, body: string): "created" | "updated" | "unchanged";
export declare function syncAll(root: string, cfg?: SimConfig): Array<[string, string]>;
/**
 * Warn when instruction files are large enough that coding-agent harnesses may
 * truncate per-file content (> 24 KB / 24,000 bytes) or demote aggregate
 * always-on instruction files (> ~20k tokens) to path pointers.
 */
export declare function contextWarnings(root: string, cfg: SimConfig): string[];
