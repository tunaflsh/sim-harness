import * as fs from "node:fs";
import * as path from "node:path";
import { SimError } from "./core/errors.js";
import { isExistingFile, readJson, writeJson } from "./core/fs.js";
import { detectGitWorktree } from "./core/git.js";
import { withFileLock } from "./core/lock.js";
import { isPlainObject, isStrictInt, normalizeSlashes } from "./core/utils.js";
export const VERSION = "1.0.0";
export const SIM_DIR = ".sim";
export const CONFIG_FILE = "config.json";
export const LOCAL_CONFIG_FILE = "local.json";
export const LOCK_FILE = ".lock";
export const PROPOSE_WORKTREES_DIR = ".sim/worktrees";
export const CONFIG_VERSION = 1;
export const TOOL_GATE_MODES = ["enforce", "warn", "off"];
export const VCS_MODES = ["tracked", "local"];
export const DEFAULT_SYNC_TARGETS = ["AGENTS.md"];
export const DEFAULT_CONFIG = {
    version: CONFIG_VERSION,
    tools_dir: "tools",
    skills_dir: ".agents/skills",
    tool_gate_mode: "enforce",
    tools_ignore: [],
    summary_budget_chars: 16000,
    vcs_mode: "tracked",
    sync_targets: DEFAULT_SYNC_TARGETS,
    queue_rule: "",
};
export function simDir(root) {
    return path.join(root, SIM_DIR);
}
export function configPath(root) {
    return path.join(root, SIM_DIR, CONFIG_FILE);
}
export function localConfigPath(root) {
    return path.join(root, SIM_DIR, LOCAL_CONFIG_FILE);
}
export function lockPath(root) {
    return path.join(root, SIM_DIR, LOCK_FILE);
}
export function isInitialized(root) {
    return isExistingFile(configPath(root));
}
export function defaultConfig() {
    return {
        ...DEFAULT_CONFIG,
        tools_ignore: [...DEFAULT_CONFIG.tools_ignore],
        sync_targets: [...DEFAULT_CONFIG.sync_targets],
    };
}
function findLocalProjectRoot(start, stopAt) {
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
export function resolveSimRoots(start) {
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
 * of `.sim/ledger.json`, `.sim/config.json`, and synced instruction files.
 */
export function withProjectLock(root, fn, options = {}) {
    return withFileLock(lockPath(root), fn, {
        ...options,
        displayLabel: `${SIM_DIR}/${LOCK_FILE}`,
    });
}
function normDir(value, key) {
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
export function normalizePortableProposeDir(value) {
    if (typeof value !== "string") {
        throw new SimError("config.propose_dir must be a string");
    }
    const trimmed = value.trim();
    if (trimmed === "") {
        return "";
    }
    const v = normalizeSlashes(trimmed);
    if (path.isAbsolute(v) || v.startsWith("/") || /^[A-Za-z]:/.test(v) || v.split("/").includes("..")) {
        throw new SimError(`config.propose_dir must be "" or "${PROPOSE_WORKTREES_DIR}" (or a relative subdirectory under it); use ${SIM_DIR}/${LOCAL_CONFIG_FILE} for machine-specific external paths`);
    }
    const norm = path.posix.normalize(v).replace(/\/+$/, "");
    if (norm !== PROPOSE_WORKTREES_DIR && !norm.startsWith(`${PROPOSE_WORKTREES_DIR}/`)) {
        throw new SimError(`config.propose_dir must be "" or "${PROPOSE_WORKTREES_DIR}" (or a relative subdirectory under it), got ${JSON.stringify(value)}; use ${SIM_DIR}/${LOCAL_CONFIG_FILE} for machine-specific external paths`);
    }
    return norm;
}
export function validateConfig(cfg) {
    if (!isPlainObject(cfg)) {
        throw new SimError("config.json must contain a JSON object");
    }
    const raw = { ...defaultConfig(), ...cfg };
    const version = raw.version;
    if (!isStrictInt(version) || version < 1 || version > CONFIG_VERSION) {
        throw new SimError(`config.version ${JSON.stringify(version)} is unsupported (expected 1..${CONFIG_VERSION})`);
    }
    const toolsDir = normDir(raw.tools_dir, "tools_dir");
    const skillsDir = normDir(raw.skills_dir, "skills_dir");
    if (!skillsDir) {
        throw new SimError("config.skills_dir must not be empty");
    }
    if (typeof raw.tool_gate_mode !== "string" || !TOOL_GATE_MODES.includes(raw.tool_gate_mode)) {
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
    if (typeof raw.vcs_mode !== "string" || !VCS_MODES.includes(raw.vcs_mode)) {
        throw new SimError(`config.vcs_mode must be one of ${VCS_MODES.join(", ")}`);
    }
    const targets = raw.sync_targets;
    if (!Array.isArray(targets)) {
        throw new SimError("config.sync_targets must be a list");
    }
    const normTargets = [];
    const seen = new Set();
    for (const t of targets) {
        if (typeof t !== "string" || !t.trim()) {
            throw new SimError("each config.sync_targets entry must be a non-empty relative file path");
        }
        const relPath = normalizeSlashes(t.trim());
        if (path.isAbsolute(relPath) ||
            relPath.startsWith("/") ||
            /^[A-Za-z]:/.test(relPath) ||
            relPath.split("/").includes("..") ||
            relPath.endsWith("/") ||
            relPath.endsWith("/.")) {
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
    const proposeDir = raw.propose_dir !== undefined ? normalizePortableProposeDir(raw.propose_dir) : "";
    return {
        version,
        tools_dir: toolsDir,
        skills_dir: skillsDir,
        tool_gate_mode: raw.tool_gate_mode,
        tools_ignore: [...ignore],
        summary_budget_chars: budget,
        vcs_mode: raw.vcs_mode,
        sync_targets: normTargets,
        queue_rule: raw.queue_rule.trim(),
        ...(toolRule ? { tool_rule: toolRule } : {}),
        ...(proposeDir ? { propose_dir: proposeDir } : {}),
    };
}
export function validateLocalConfig(raw) {
    if (!isPlainObject(raw)) {
        throw new SimError(`${SIM_DIR}/${LOCAL_CONFIG_FILE} must contain a JSON object`);
    }
    const unknownKeys = Object.keys(raw).filter((k) => k !== "propose_dir");
    if (unknownKeys.length > 0) {
        throw new SimError(`${SIM_DIR}/${LOCAL_CONFIG_FILE} contains unknown key(s): ${unknownKeys.join(", ")}`);
    }
    if (raw.propose_dir === undefined) {
        return {};
    }
    if (typeof raw.propose_dir !== "string") {
        throw new SimError(`${SIM_DIR}/${LOCAL_CONFIG_FILE} propose_dir must be a string`);
    }
    const trimmed = raw.propose_dir.trim();
    if (trimmed === "") {
        throw new SimError(`${SIM_DIR}/${LOCAL_CONFIG_FILE} propose_dir must be "${PROPOSE_WORKTREES_DIR}" (or a subdirectory under it) or an external directory outside the Git repository`);
    }
    return { propose_dir: trimmed };
}
export function loadLocalConfig(root) {
    const p = localConfigPath(root);
    if (!fs.existsSync(p)) {
        return {};
    }
    if (!isExistingFile(p)) {
        throw new SimError(`${SIM_DIR}/${LOCAL_CONFIG_FILE} must be a regular JSON file`);
    }
    return validateLocalConfig(readJson(p));
}
export function loadConfig(root) {
    const p = configPath(root);
    if (!isInitialized(root)) {
        throw new SimError(`${root} is not a sim-harness project (missing ${SIM_DIR}/${CONFIG_FILE}); run \`sim init\``);
    }
    return validateConfig(readJson(p));
}
export function writeConfig(root, cfg) {
    const validated = validateConfig(cfg);
    writeJson(configPath(root), validated);
    return validated;
}
