import * as path from "node:path";

import { isExistingFile } from "../core/fs.js";

export const VERSION = "1.0.0";
export const SIM_DIR = ".sim";
export const CONFIG_FILE = "config.json";
export const LEDGER_FILE = "ledger.json";
export const QUEUE_FILE = "queue.json";
export const LOCK_FILE = ".lock";
export const CONFIG_VERSION = 1;

export const TOOL_GATE_MODES = ["enforce", "warn", "off"] as const;
export const VCS_MODES = ["tracked", "local"] as const;

export type ToolGateMode = (typeof TOOL_GATE_MODES)[number];
export type VcsMode = (typeof VCS_MODES)[number];

export interface SimConfig {
  version: number;
  project: string;
  tools_dir: string;
  skills_dir: string;
  tool_gate_mode: ToolGateMode;
  tools_ignore: string[];
  summary_budget_chars: number;
  vcs_mode: VcsMode;
  sync_targets: string[];
}

export const DEFAULT_SYNC_TARGETS: string[] = ["AGENTS.md"];

export const DEFAULT_CONFIG: SimConfig = {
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

export function simDir(root: string): string {
  return path.join(root, SIM_DIR);
}

export function configPath(root: string): string {
  return path.join(root, SIM_DIR, CONFIG_FILE);
}

export function ledgerPath(root: string): string {
  return path.join(root, SIM_DIR, LEDGER_FILE);
}

export function queuePath(root: string): string {
  return path.join(root, SIM_DIR, QUEUE_FILE);
}

export function lockPath(root: string): string {
  return path.join(root, SIM_DIR, LOCK_FILE);
}

export function isInitialized(root: string): boolean {
  return isExistingFile(configPath(root));
}

export function defaultConfig(project = ""): SimConfig {
  return {
    ...DEFAULT_CONFIG,
    project,
    tools_ignore: [...DEFAULT_CONFIG.tools_ignore],
    sync_targets: [...DEFAULT_CONFIG.sync_targets],
  };
}
