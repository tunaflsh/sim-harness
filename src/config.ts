import * as path from "node:path";

import { SimError } from "./core/errors.js";
import { isExistingFile, readJson, writeJson } from "./core/fs.js";
import { detectGitWorktree } from "./core/git.js";
import { withFileLock, type LockOptions } from "./core/lock.js";
import { isPlainObject, isStrictInt, normalizeSlashes } from "./core/utils.js";

export const VERSION = "2.0.1";
export const SIM_DIR = ".sim";
export const CONFIG_FILE = "config.json";
export const LOCK_FILE = ".lock";
export const PROPOSE_WORKTREES_DIR = ".sim/worktrees";
export const SKILL_DRAFTS_DIR = `${SIM_DIR}/skill-drafts`;
export const CONFIG_VERSION = 2;

export const TOOL_GATE_MODES = ["enforce", "warn", "off"] as const;
export const VCS_MODES = ["tracked", "local"] as const;

export type ToolGateMode = (typeof TOOL_GATE_MODES)[number];
export type VcsMode = (typeof VCS_MODES)[number];

export interface SimConfig {
  version: number;
  harness_version?: string;
  tools_dir: string;
  skills_dir: string;
  tool_gate_mode: ToolGateMode;
  tools_ignore: string[];
  summary_budget_chars: number;
  vcs_mode: VcsMode;
  sync_targets: string[];
  queue_rule: string;
  tool_rule?: string;
}

export const DEFAULT_SYNC_TARGETS: string[] = ["AGENTS.md"];

export const DEFAULT_CONFIG: SimConfig = {
  version: CONFIG_VERSION,
  harness_version: VERSION,
  tools_dir: "tools",
  skills_dir: ".agents/skills",
  tool_gate_mode: "enforce",
  tools_ignore: [],
  summary_budget_chars: 16000,
  vcs_mode: "tracked",
  sync_targets: DEFAULT_SYNC_TARGETS,
  queue_rule: "",
};

export function configPath(root: string): string {
  return path.join(root, SIM_DIR, CONFIG_FILE);
}

export function lockPath(root: string): string {
  return path.join(root, SIM_DIR, LOCK_FILE);
}

export function isInitialized(root: string): boolean {
  return isExistingFile(configPath(root));
}

export function defaultConfig(): SimConfig {
  return {
    ...DEFAULT_CONFIG,
    tools_ignore: [...DEFAULT_CONFIG.tools_ignore],
    sync_targets: [...DEFAULT_CONFIG.sync_targets],
  };
}

export interface SimRoots {
  /** Canonical project root owning `.sim/` (resolved to primary worktree when inside a linked worktree). */
  simRoot: string;
  /** Working-tree project root corresponding to the caller's worktree (for tools/skills/git checks). */
  worktreeRoot: string;
}

function findLocalProjectRoot(start: string, stopAt?: string): string | null {
  let cur = path.resolve(start);
  const stop = stopAt ? path.resolve(stopAt) : null;
  while (true) {
    if (isInitialized(cur)) {
      return cur;
    }
    if (stop && cur === stop) {
      return null;
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      return null;
    }
    cur = parent;
  }
}

/**
 * Resolve both the canonical `.sim/` root (`simRoot`, always in the primary Git worktree when
 * called from a linked worktree) and the caller's corresponding working-tree root (`worktreeRoot`).
 */
export function resolveSimRoots(start?: string): SimRoots | null {
  const startDir = path.resolve(start || process.cwd());
  const wt = detectGitWorktree(startDir);
  if (wt?.isLinked) {
    const rel = path.relative(wt.worktreeTop, startDir);
    const mappedStart = rel ? path.join(wt.primaryTop, rel) : wt.primaryTop;
    const primarySimRoot = findLocalProjectRoot(mappedStart, wt.primaryTop);
    if (primarySimRoot) {
      const subRel = path.relative(wt.primaryTop, primarySimRoot);
      const worktreeRoot = subRel ? path.join(wt.worktreeTop, subRel) : wt.worktreeTop;
      return { simRoot: primarySimRoot, worktreeRoot };
    }
    return null;
  }
  const local = findLocalProjectRoot(startDir);
  return local ? { simRoot: local, worktreeRoot: local } : null;
}

/**
 * Exclusive advisory lockfile (`.sim/.lock`) guarding read-modify-write cycles
 * of `.sim/ledger.json`, `.sim/queue.json`, `.sim/proposals.json`, `.sim/config.json`,
 * `.sim/skill-drafts/`, and synced instruction files.
 */
export function withProjectLock<T>(
  root: string,
  fn: () => T | Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  return withFileLock(lockPath(root), fn, {
    ...options,
    displayLabel: `${SIM_DIR}/${LOCK_FILE}`,
  });
}

function normDir(value: unknown, key: string): string {
  if (typeof value !== "string") {
    throw new SimError(`config.${key} must be a string`);
  }
  let v = normalizeSlashes(value.trim());
  if (v === "") {
    return "";
  }
  if (path.isAbsolute(v) || v.startsWith("/") || /^[A-Za-z]:/.test(v) || v.split("/").includes("..")) {
    throw new SimError(`config.${key} must be a path relative to the project root`);
  }
  v = path.posix.normalize(v).replace(/\/+$/, "");
  if (v === "." || v === "") {
    throw new SimError(`config.${key} must be a subdirectory, not the project root itself`);
  }
  return v;
}

const HARNESS_VERSION_RE = /^\d+\.\d+\.\d+$/;

export function validateConfig(cfg: unknown): SimConfig {
  if (!isPlainObject(cfg)) {
    throw new SimError("config.json must contain a JSON object");
  }
  const hasExplicitVersion = Object.hasOwn(cfg, "version");
  const hasExplicitHarnessVersion = Object.hasOwn(cfg, "harness_version");
  const raw = { ...defaultConfig(), ...cfg };

  const version = raw.version;
  if (!isStrictInt(version) || version < 1 || version > CONFIG_VERSION) {
    throw new SimError(`config.version ${JSON.stringify(version)} is unsupported (expected 1..${CONFIG_VERSION})`);
  }

  let harnessVersion: string | undefined;
  if (hasExplicitHarnessVersion && cfg.harness_version !== undefined) {
    if (typeof cfg.harness_version !== "string" || !HARNESS_VERSION_RE.test(cfg.harness_version.trim())) {
      throw new SimError("config.harness_version must be a semantic version string (X.Y.Z)");
    }
    harnessVersion = cfg.harness_version.trim();
  } else if (!hasExplicitVersion) {
    harnessVersion = VERSION;
  }

  const toolsDir = normDir(raw.tools_dir, "tools_dir");
  const skillsDir = normDir(raw.skills_dir, "skills_dir");
  if (!skillsDir) {
    throw new SimError("config.skills_dir must not be empty");
  }

  if (typeof raw.tool_gate_mode !== "string" || !(TOOL_GATE_MODES as readonly string[]).includes(raw.tool_gate_mode)) {
    throw new SimError(`config.tool_gate_mode must be one of ${TOOL_GATE_MODES.join(", ")}`);
  }

  const ignore = raw.tools_ignore;
  if (!Array.isArray(ignore) || !ignore.every((p) => typeof p === "string")) {
    throw new SimError("config.tools_ignore must be a list of glob strings");
  }

  const budget = raw.summary_budget_chars;
  if (!isStrictInt(budget) || budget <= 0) {
    throw new SimError("config.summary_budget_chars must be a positive integer");
  }

  if (typeof raw.vcs_mode !== "string" || !(VCS_MODES as readonly string[]).includes(raw.vcs_mode)) {
    throw new SimError(`config.vcs_mode must be one of ${VCS_MODES.join(", ")}`);
  }

  const targets = raw.sync_targets;
  if (!Array.isArray(targets)) {
    throw new SimError("config.sync_targets must be a list");
  }
  const normTargets: string[] = [];
  const seen = new Set<string>();
  for (const t of targets as unknown[]) {
    if (typeof t !== "string" || !t.trim()) {
      throw new SimError("each config.sync_targets entry must be a non-empty relative file path");
    }
    const relPath = normalizeSlashes(t.trim());
    if (
      path.isAbsolute(relPath) ||
      relPath.startsWith("/") ||
      /^[A-Za-z]:/.test(relPath) ||
      relPath.split("/").includes("..") ||
      relPath.endsWith("/") ||
      relPath.endsWith("/.")
    ) {
      throw new SimError(`sync target ${JSON.stringify(relPath)} must be a relative file path inside the project`);
    }
    const key = path.posix.normalize(relPath);
    if (key === "." || key === "") {
      throw new SimError(`sync target ${JSON.stringify(relPath)} must be a relative file path inside the project`);
    }
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    normTargets.push(key);
  }

  if (typeof raw.queue_rule !== "string") {
    throw new SimError("config.queue_rule must be a string");
  }
  if (raw.tool_rule !== undefined && typeof raw.tool_rule !== "string") {
    throw new SimError("config.tool_rule must be a string");
  }
  const toolRule = typeof raw.tool_rule === "string" ? raw.tool_rule.trim() : "";

  return {
    version,
    ...(harnessVersion ? { harness_version: harnessVersion } : {}),
    tools_dir: toolsDir,
    skills_dir: skillsDir,
    tool_gate_mode: raw.tool_gate_mode as ToolGateMode,
    tools_ignore: [...ignore],
    summary_budget_chars: budget,
    vcs_mode: raw.vcs_mode as VcsMode,
    sync_targets: normTargets,
    queue_rule: raw.queue_rule.trim(),
    ...(toolRule ? { tool_rule: toolRule } : {}),
  };
}

export function loadConfig(root: string): SimConfig {
  const p = configPath(root);
  if (!isInitialized(root)) {
    throw new SimError(`${root} is not a sim-harness project (missing ${SIM_DIR}/${CONFIG_FILE}); run \`sim init\``);
  }
  return validateConfig(readJson(p));
}

export function writeConfig(root: string, cfg: unknown): SimConfig {
  const validated = validateConfig(cfg);
  writeJson(configPath(root), validated);
  return validated;
}
