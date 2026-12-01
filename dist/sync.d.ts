import { SimError, type SimConfig } from "./config.js";
export declare const START = "<!-- SIM:START -->";
export declare const END = "<!-- SIM:END -->";
export declare const EXCLUDE_LINE = ".sim/";
export declare const EXCLUDE_COMMENT = "# sim-harness: keep SIM ledger local (vcs_mode=local)";
export declare const HOOK_START = "# SIM:PRE-COMMIT:START";
export declare const HOOK_END = "# SIM:PRE-COMMIT:END";
export declare const TRUNCATE_BYTES = 24000;
export declare const CONTEXT_TOKEN_LIMIT = 20000;
export declare const CHARS_PER_TOKEN = 4;
export declare class SyncError extends SimError {
    results?: Array<[string, string]>;
    constructor(message: string, results?: Array<[string, string]>);
}
export declare function renderBlock(body: string, newline?: string): string;
export declare function extractBlock(text: string): string | null;
export declare function applyFenced(text: string, body: string): string;
export declare function syncTarget(root: string, targetPath: string, body: string): "created" | "updated" | "unchanged";
/**
 * Warn when instruction files are large enough that coding-agent harnesses may
 * truncate per-file content (> 24 KB / 24,000 bytes) or demote aggregate
 * always-on instruction files (> ~20k tokens) to path pointers.
 */
export declare function contextWarnings(root: string, cfg: SimConfig): string[];
export declare function syncAll(root: string, cfg?: SimConfig): Array<[string, string]>;
export declare function gitExcludePath(root: string, options?: {
    useGitBinary?: boolean;
}): string | null;
export declare function configureVcs(root: string, mode: string, options?: {
    useGitBinary?: boolean;
}): string[];
export declare function renderPreCommitBlock(options?: {
    projectRel?: string;
    fallbackCliPath?: string;
}): string;
export declare function applyPreCommitHook(existing: string | null, block: string): string;
export interface InstallGitHookResult {
    path: string;
    status: "created" | "updated" | "unchanged";
}
/**
 * Idempotently install a fenced `sim check-tools --staged --strict` block into
 * the repository's `pre-commit` hook (preserving any existing hook content).
 */
export declare function installGitHook(root: string, options?: {
    fallbackCliPath?: string;
}): InstallGitHookResult;
