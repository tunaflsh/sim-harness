import { type SimConfig, type ToolGateMode, type VcsMode } from "../config.js";
export interface InitPatch {
    projectName?: string;
    toolsDir?: string;
    skillsDir?: string;
    toolGateMode?: ToolGateMode;
    toolsIgnore?: string[];
    summaryBudgetChars?: number;
    vcsMode?: VcsMode;
    syncTargets?: string[];
    queueRule?: string;
}
export interface ExecuteInitOptions {
    root: string;
    force?: boolean;
    installGitHook?: boolean;
    patch?: InitPatch;
    /** Create `root` directory if missing (MCP) vs require existing directory (CLI). Default: false. */
    createDir?: boolean;
    /** Validate existing `ledger.json` with `loadLedger` before writing config (CLI). Default: false. */
    validateExistingLedger?: boolean;
    /** Fallback project name when `path.basename(root)` is empty (e.g. `"project"` in MCP). Default: `""`. */
    defaultProjectNameFallback?: string;
    /** Command label in linked-worktree error message (e.g. ``"`sim init`"`` or `"'init'"`). Default: `"'init'"`. */
    worktreeLabel?: string;
    /** Pre-validate config before acquiring the lock so invalid values never create `.sim/.lock`. Default: false. */
    preValidate?: boolean;
    /** Optional guard invoked after directory/worktree checks and before `prepareConfig`. */
    beforePrepare?: () => void;
    /** Optional async/sync config transform (e.g. interactive TTY prompts) run before locking. */
    prepareConfig?: (base: SimConfig, existing: boolean) => SimConfig | Promise<SimConfig>;
}
export interface InitResult {
    root: string;
    existing: boolean;
    ledgerCreated: boolean;
    vcsMessages: string[];
    syncResults: Array<[string, string]>;
    syncFailed: boolean;
    syncError?: string;
    hookNote: string | null;
    warnings: string[];
}
export declare function applyInitPatch(base: SimConfig, patch?: InitPatch): SimConfig;
export declare function executeInit(options: ExecuteInitOptions): Promise<InitResult>;
