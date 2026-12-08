import { type SimConfig } from "../config/constants.js";
export declare const TRUNCATE_BYTES = 24000;
export declare const CONTEXT_TOKEN_LIMIT = 20000;
export declare const CHARS_PER_TOKEN = 4;
/**
 * Warn when instruction files are large enough that coding-agent harnesses may
 * truncate per-file content (> 24 KB / 24,000 bytes) or demote aggregate
 * always-on instruction files (> ~20k tokens) to path pointers.
 */
export declare function contextWarnings(root: string, cfg: SimConfig): string[];
