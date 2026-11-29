export declare const VERSION = "1.0.0";
export declare const SIM_DIR = ".sim";
export declare const CONFIG_FILE = "config.json";
export declare const LEDGER_FILE = "ledger.json";
export declare const LOCK_FILE = ".lock";
export declare const CONFIG_VERSION = 1;
export declare const TOOL_GATE_MODES: readonly ["enforce", "warn", "off"];
export declare const VCS_MODES: readonly ["tracked", "local"];
export declare const SYNC_MODES: readonly ["fenced", "standalone"];
export type ToolGateMode = (typeof TOOL_GATE_MODES)[number];
export type VcsMode = (typeof VCS_MODES)[number];
export type SyncMode = (typeof SYNC_MODES)[number];
export interface SyncTarget {
    path: string;
    mode: SyncMode;
}
export interface SimConfig {
    version: number;
    project: string;
    meta_fields: string[];
    tools_dir: string;
    skills_dir: string;
    tool_gate_mode: ToolGateMode;
    tools_ignore: string[];
    summary_budget_chars: number;
    push_max_chars: number;
    auto_sync_on_write: boolean;
    vcs_mode: VcsMode;
    sync_targets: SyncTarget[];
}
export declare const DEFAULT_SYNC_TARGETS: SyncTarget[];
export declare const DEFAULT_CONFIG: SimConfig;
export declare class SimError extends Error {
    constructor(message: string);
}
export declare function simDir(root: string): string;
export declare function configPath(root: string): string;
export declare function ledgerPath(root: string): string;
export declare function lockPath(root: string): string;
export declare function isInitialized(root: string): boolean;
export declare function findProjectRoot(start?: string): string | null;
/**
 * Resolve symlinks for the deepest existing ancestor of `targetPath` and join
 * the remaining segments. Matches Python's `os.path.realpath` even when the
 * target file does not exist yet.
 */
export declare function realpathSafe(targetPath: string): string;
export declare function safeRelpath(root: string, rel: string, what?: string): string;
export declare function atomicWrite(filePath: string, text: string): void;
export declare function readJson(filePath: string): unknown;
export declare function writeJson(filePath: string, data: unknown): void;
export interface LockOptions {
    timeoutMs?: number;
    staleMs?: number;
    retryMinMs?: number;
    retryMaxMs?: number;
}
/**
 * Exclusive advisory lockfile (`.sim/.lock`) guarding read-modify-write cycles
 * of `.sim/ledger.json`, `.sim/config.json`, and synced instruction files.
 * Includes jittered retry, timeout, and race-safe stale-lock recovery.
 */
export declare function withProjectLock<T>(root: string, fn: () => T | Promise<T>, options?: LockOptions): Promise<T>;
export declare function defaultConfig(project?: string): SimConfig;
export declare function validateConfig(cfg: unknown): SimConfig;
export declare function loadConfig(root: string): SimConfig;
export declare function writeConfig(root: string, cfg: unknown): SimConfig;
