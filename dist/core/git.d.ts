export declare const COMMIT_HASH_RE: RegExp;
export declare const COMMIT_SHA_RE: RegExp;
export interface GitRunResult {
    ok: boolean;
    missingGit: boolean;
    stdout: string;
    stderr: string;
}
export interface GitReadOnlyResult {
    ok: boolean;
    missingGit: boolean;
    stdout: string;
}
export interface GitRunOptions {
    timeout?: number;
    input?: string;
    trim?: boolean;
}
export interface GitWorktreeInfo {
    worktreeTop: string;
    primaryTop: string;
    isLinked: boolean;
}
export interface ResolvedDotGit {
    gitDir: string;
    commonDir: string | null;
    hasCommonDir: boolean;
}
export declare function runGit(cwd: string, args: string[], extraEnv?: Record<string, string>, options?: GitRunOptions): GitRunResult;
export declare function runGitReadOnly(cwd: string, args: string[], options?: GitRunOptions): GitReadOnlyResult;
/**
 * Resolve `.git` (directory or gitfile) in `worktreeDir` to its `gitDir` and `commonDir`.
 * Returns `null` if `.git` is a file without a valid `gitdir:` header.
 */
export declare function resolveGitDirFromDotGit(worktreeDir: string): ResolvedDotGit | null;
/**
 * Pure-fs detection of whether `start` lies inside a Git worktree, and if linked,
 * which primary worktree owns `.git/`. Returns `null` outside Git repos, and treats
 * worktrees attached to a bare repository as non-linked roots.
 */
export declare function detectGitWorktree(start?: string): GitWorktreeInfo | null;
export declare function resolveGitDir(worktreeDir: string): string;
export declare function verifyGitCommit(gitDir: string, ref: string, fieldName: string): string;
export declare function normalizeCommitShas(values?: Iterable<string> | null, fieldName?: string): string[];
export interface CommitMetadata {
    sha: string;
    shortSha: string;
    date: string;
    subject: string;
    files: string[];
}
export declare const FIND_COMMIT_FILES_LIMIT = 8;
export declare function parseGitShowMetadata(stdout: string): CommitMetadata | null;
export declare function readCommitMetadata(gitDir: string, shas: Iterable<string>): Map<string, CommitMetadata>;
export declare function listConflictedFiles(gitDir: string): string[];
export declare function commitPatchId(worktreeDir: string, sha: string): string;
export declare function parsePorcelainZPaths(stdout: string): string[];
