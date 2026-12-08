export declare const HOOK_START = "# SIM:PRE-COMMIT:START";
export declare const HOOK_END = "# SIM:PRE-COMMIT:END";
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
