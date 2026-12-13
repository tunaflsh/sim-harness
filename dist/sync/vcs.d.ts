export declare const EXCLUDE_LINE = ".sim/";
export declare const EXCLUDE_COMMENT = "# sim-harness: keep SIM ledger local (vcs_mode=local)";
export declare const TRANSIENT_EXCLUDE_COMMENT = "# sim-harness: exclude transient SIM runtime state";
export declare const TRANSIENT_EXCLUDE_LINES: readonly [".sim/queue.json", ".sim/proposals.json", ".sim/.lock", ".sim/usage.jsonl", ".sim/worktrees/", ".sim/skill-drafts/"];
export declare function gitExcludePath(root: string, options?: {
    useGitBinary?: boolean;
}): string | null;
export declare function configureVcs(root: string, mode: string, options?: {
    useGitBinary?: boolean;
}): string[];
