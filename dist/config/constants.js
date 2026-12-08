import * as path from "node:path";
import { isExistingFile } from "../core/fs.js";
export const VERSION = "1.0.0";
export const SIM_DIR = ".sim";
export const CONFIG_FILE = "config.json";
export const LEDGER_FILE = "ledger.json";
export const QUEUE_FILE = "queue.json";
export const LOCK_FILE = ".lock";
export const CONFIG_VERSION = 1;
export const TOOL_GATE_MODES = ["enforce", "warn", "off"];
export const VCS_MODES = ["tracked", "local"];
export const DEFAULT_SYNC_TARGETS = ["AGENTS.md"];
export const DEFAULT_CONFIG = {
    version: CONFIG_VERSION,
    project: "",
    tools_dir: "tools",
    skills_dir: ".agents/skills",
    tool_gate_mode: "enforce",
    tools_ignore: [],
    summary_budget_chars: 16000,
    vcs_mode: "tracked",
    sync_targets: DEFAULT_SYNC_TARGETS,
};
export function simDir(root) {
    return path.join(root, SIM_DIR);
}
export function configPath(root) {
    return path.join(root, SIM_DIR, CONFIG_FILE);
}
export function ledgerPath(root) {
    return path.join(root, SIM_DIR, LEDGER_FILE);
}
export function queuePath(root) {
    return path.join(root, SIM_DIR, QUEUE_FILE);
}
export function lockPath(root) {
    return path.join(root, SIM_DIR, LOCK_FILE);
}
export function isInitialized(root) {
    return isExistingFile(configPath(root));
}
export function defaultConfig(project = "") {
    return {
        ...DEFAULT_CONFIG,
        project,
        tools_ignore: [...DEFAULT_CONFIG.tools_ignore],
        sync_targets: [...DEFAULT_CONFIG.sync_targets],
    };
}
