import { type LockOptions } from "./core/lock.js";
export declare const VERSION = "1.0.0";
export declare const SIM_DIR = ".sim";
export declare const CONFIG_FILE = "config.json";
export declare const LOCAL_CONFIG_FILE = "local.json";
export declare const LOCK_FILE = ".lock";
export declare const PROPOSE_WORKTREES_DIR = ".sim/worktrees";
export declare const CONFIG_VERSION = 1;
export declare const TOOL_GATE_MODES: readonly ["enforce", "warn", "off"];
export declare const VCS_MODES: readonly ["tracked", "local"];
export type ToolGateMode = (typeof TOOL_GATE_MODES)[number];
export type VcsMode = (typeof VCS_MODES)[number];
export interface SimConfig {
    version: number;
    tools_dir: string;
    skills_dir: string;
    tool_gate_mode: ToolGateMode;
    tools_ignore: string[];
    summary_budget_chars: number;
    vcs_mode: VcsMode;
    sync_targets: string[];
    queue_rule: string;
    tool_rule?: string;
    propose_dir?: string;
}
export interface SimLocalConfig {
    propose_dir?: string;
}
export declare const DEFAULT_SYNC_TARGETS: string[];
export declare const DEFAULT_CONFIG: SimConfig;
export declare function simDir(root: string): string;
export declare function configPath(root: string): string;
export declare function localConfigPath(root: string): string;
export declare function lockPath(root: string): string;
export declare function isInitialized(root: string): boolean;
export declare function defaultConfig(): SimConfig;
export interface SimRoots {
    /** Canonical project root owning `.sim/` (resolved to primary worktree when inside a linked worktree). */
    simRoot: string;
    /** Working-tree project root corresponding to the caller's worktree (for tools/skills/git checks). */
    worktreeRoot: string;
}
/**
 * Resolve both the canonical `.sim/` root (`simRoot`, always in the primary Git worktree when
 * called from a linked worktree) and the caller's corresponding working-tree root (`worktreeRoot`).
 */
export declare function resolveSimRoots(start?: string): SimRoots | null;
/**
 * Exclusive advisory lockfile (`.sim/.lock`) guarding read-modify-write cycles
 * of `.sim/ledger.json`, `.sim/config.json`, and synced instruction files.
 */
export declare function withProjectLock<T>(root: string, fn: () => T | Promise<T>, options?: LockOptions): Promise<T>;
export declare function normalizePortableProposeDir(value: unknown): string;
export declare function validateConfig(cfg: unknown): SimConfig;
export declare function validateLocalConfig(raw: unknown): SimLocalConfig;
export declare function loadLocalConfig(root: string): SimLocalConfig;
export declare function loadConfig(root: string): SimConfig;
export declare function writeConfig(root: string, cfg: unknown): SimConfig;
