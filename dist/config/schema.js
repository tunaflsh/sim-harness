import * as path from "node:path";
import { SimError } from "../core/errors.js";
import { readJson, writeJson } from "../core/fs.js";
import { isPlainObject, isStrictInt, normalizeSlashes } from "../core/utils.js";
import { CONFIG_FILE, CONFIG_VERSION, configPath, defaultConfig, isInitialized, SIM_DIR, TOOL_GATE_MODES, VCS_MODES, } from "./constants.js";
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
export function validateConfig(cfg) {
    if (!isPlainObject(cfg)) {
        throw new SimError("config.json must contain a JSON object");
    }
    const raw = { ...defaultConfig(), ...cfg };
    const version = raw.version;
    if (!isStrictInt(version) || version < 1 || version > CONFIG_VERSION) {
        throw new SimError(`config.version ${JSON.stringify(version)} is unsupported (expected 1..${CONFIG_VERSION})`);
    }
    if (typeof raw.project !== "string") {
        throw new SimError("config.project must be a string");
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
    return {
        version,
        project: raw.project,
        tools_dir: toolsDir,
        skills_dir: skillsDir,
        tool_gate_mode: raw.tool_gate_mode,
        tools_ignore: [...ignore],
        summary_budget_chars: budget,
        vcs_mode: raw.vcs_mode,
        sync_targets: normTargets,
    };
}
export function loadConfig(root) {
    const p = configPath(root);
    if (!isInitialized(root)) {
        throw new SimError(`${root} is not a sim-harness project (missing ${SIM_DIR}/${CONFIG_FILE}); run \`sim init\``);
    }
    const cfg = validateConfig(readJson(p));
    if (!cfg.project) {
        cfg.project = path.basename(path.resolve(root));
    }
    return cfg;
}
export function writeConfig(root, cfg) {
    const validated = validateConfig(cfg);
    writeJson(configPath(root), validated);
    return validated;
}
