import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
export const VERSION = "1.0.0";
export const SIM_DIR = ".sim";
export const CONFIG_FILE = "config.json";
export const LEDGER_FILE = "ledger.json";
export const LOCK_FILE = ".lock";
export const CONFIG_VERSION = 1;
export const TOOL_GATE_MODES = ["enforce", "warn", "off"];
export const VCS_MODES = ["tracked", "local"];
export const SYNC_MODES = ["fenced", "standalone"];
export const DEFAULT_SYNC_TARGETS = [{ path: "AGENTS.md", mode: "fenced" }];
export const DEFAULT_CONFIG = {
    version: CONFIG_VERSION,
    project: "",
    meta_fields: [],
    tools_dir: "tools",
    skills_dir: ".agents/skills",
    tool_gate_mode: "enforce",
    tools_ignore: [],
    summary_budget_chars: 16000,
    // Hard cap on each synced block. Defaults to 0 (100% static pull-only pointer)
    // so routine ledger writes never edit instruction files and invalidate the LLM
    // input prompt cache, nor push files over harness truncation limits (~24 KB /
    // ~20k aggregate tokens). Set e.g. 6000 to opt into a size-capped pushed snapshot.
    push_max_chars: 0,
    auto_sync_on_write: true,
    vcs_mode: "tracked",
    sync_targets: DEFAULT_SYNC_TARGETS,
};
export class SimError extends Error {
    constructor(message) {
        super(message);
        this.name = "SimError";
    }
}
// --------------------------------------------------------------------------- paths
export function simDir(root) {
    return path.join(root, SIM_DIR);
}
export function configPath(root) {
    return path.join(root, SIM_DIR, CONFIG_FILE);
}
export function ledgerPath(root) {
    return path.join(root, SIM_DIR, LEDGER_FILE);
}
export function lockPath(root) {
    return path.join(root, SIM_DIR, LOCK_FILE);
}
export function isInitialized(root) {
    try {
        return fs.statSync(configPath(root)).isFile();
    }
    catch {
        return false;
    }
}
export function findProjectRoot(start) {
    let cur = path.resolve(start || process.cwd());
    while (true) {
        if (isInitialized(cur)) {
            return cur;
        }
        const parent = path.dirname(cur);
        if (parent === cur) {
            return null;
        }
        cur = parent;
    }
}
/**
 * Resolve symlinks for the deepest existing ancestor of `targetPath` and join
 * the remaining segments. Matches Python's `os.path.realpath` even when the
 * target file does not exist yet.
 */
export function realpathSafe(targetPath) {
    let cur = path.resolve(targetPath);
    const tail = [];
    while (true) {
        try {
            const resolved = fs.realpathSync(cur);
            return tail.length ? path.join(resolved, ...tail.reverse()) : resolved;
        }
        catch (err) {
            const code = err.code;
            if (code !== "ENOENT" && code !== "ENOTDIR") {
                // E.g. ELOOP or permission error; fall back to resolved lexical path.
                return tail.length ? path.join(cur, ...tail.reverse()) : cur;
            }
            const parent = path.dirname(cur);
            if (parent === cur) {
                return tail.length ? path.join(cur, ...tail.reverse()) : cur;
            }
            tail.push(path.basename(cur));
            cur = parent;
        }
    }
}
export function safeRelpath(root, rel, what = "path") {
    if (typeof rel !== "string" || !rel.trim()) {
        throw new SimError(`${what} must be a non-empty relative path`);
    }
    if (path.isAbsolute(rel) || rel.startsWith("/") || rel.startsWith("\\")) {
        throw new SimError(`${what} must be relative to the project root, got ${JSON.stringify(rel)}`);
    }
    const rootAbs = realpathSafe(root);
    const full = realpathSafe(path.join(rootAbs, rel));
    if (full !== rootAbs && !full.startsWith(rootAbs + path.sep)) {
        throw new SimError(`${what} escapes the project root: ${JSON.stringify(rel)}`);
    }
    return path.join(root, path.normalize(rel));
}
// --------------------------------------------------------------------------- io
function resolveWriteTarget(filePath) {
    // Write through symlinks (e.g. CLAUDE.md -> AGENTS.md stays a symlink and
    // updates the target file instead of replacing the link).
    try {
        const lst = fs.lstatSync(filePath);
        if (lst.isSymbolicLink()) {
            const target = fs.readlinkSync(filePath);
            const resolved = path.isAbsolute(target) ? target : path.resolve(path.dirname(filePath), target);
            return realpathSafe(resolved);
        }
    }
    catch {
        // Does not exist yet; resolve parent symlinks.
    }
    return realpathSafe(filePath);
}
export function atomicWrite(filePath, text) {
    const target = resolveWriteTarget(filePath);
    const parent = path.dirname(target);
    fs.mkdirSync(parent, { recursive: true });
    let mode = null;
    try {
        mode = fs.statSync(target).mode & 0o7777;
    }
    catch {
        mode = null;
    }
    const tmp = path.join(parent, `.sim-tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`);
    let fd = null;
    try {
        fd = fs.openSync(tmp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, mode ?? 0o666);
        fs.writeFileSync(fd, text, { encoding: "utf8" });
        fs.closeSync(fd);
        fd = null;
        if (mode !== null) {
            fs.chmodSync(tmp, mode);
        }
        fs.renameSync(tmp, target);
    }
    catch (err) {
        if (fd !== null) {
            try {
                fs.closeSync(fd);
            }
            catch {
                // ignore
            }
        }
        try {
            fs.unlinkSync(tmp);
        }
        catch {
            // ignore
        }
        throw err;
    }
}
export function readJson(filePath) {
    const raw = fs.readFileSync(filePath, "utf8");
    try {
        return JSON.parse(raw);
    }
    catch (err) {
        throw new SimError(`${filePath} is not valid JSON: ${err.message}`);
    }
}
export function writeJson(filePath, data) {
    atomicWrite(filePath, JSON.stringify(data, null, 2) + "\n");
}
function isPidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) {
        return false;
    }
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (err) {
        const code = err.code;
        // EPERM means the process exists, owned by another user.
        return code === "EPERM";
    }
}
function parseLockPayload(filePath) {
    try {
        const raw = fs.readFileSync(filePath, "utf8");
        if (!raw.trim()) {
            return null;
        }
        const parsed = JSON.parse(raw);
        if (typeof parsed === "object" &&
            parsed !== null &&
            typeof parsed.pid === "number" &&
            typeof parsed.hostname === "string" &&
            typeof parsed.createdAt === "number" &&
            typeof parsed.token === "string") {
            return parsed;
        }
        return null;
    }
    catch {
        return null;
    }
}
function isLockStale(st, payload, staleMs) {
    const now = Date.now();
    const mtimeAge = Math.max(0, now - st.mtimeMs);
    if (mtimeAge >= staleMs) {
        return true;
    }
    if (payload) {
        const createdAge = Math.max(0, now - payload.createdAt);
        if (createdAge >= staleMs) {
            return true;
        }
        if (payload.hostname === os.hostname() && payload.pid !== process.pid && !isPidAlive(payload.pid)) {
            return true;
        }
    }
    return false;
}
function tryRecoverStaleLock(lp, expectedIno, expectedToken, staleMs) {
    const recoverPath = `${lp}.recover`;
    // Clean up an abandoned recovery guard if older than 5s.
    try {
        const rst = fs.statSync(recoverPath);
        if (Date.now() - rst.mtimeMs > 5000) {
            fs.unlinkSync(recoverPath);
        }
    }
    catch {
        // ignore
    }
    let rfd;
    try {
        rfd = fs.openSync(recoverPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o644);
        fs.closeSync(rfd);
    }
    catch {
        return;
    }
    try {
        let curStat;
        try {
            curStat = fs.statSync(lp);
        }
        catch {
            return;
        }
        if (expectedIno !== 0 && curStat.ino !== expectedIno) {
            return;
        }
        const curPayload = parseLockPayload(lp);
        if (expectedToken !== undefined && curPayload?.token !== expectedToken) {
            return;
        }
        if (isLockStale(curStat, curPayload, staleMs)) {
            try {
                fs.unlinkSync(lp);
            }
            catch {
                // already removed
            }
        }
    }
    finally {
        try {
            fs.unlinkSync(recoverPath);
        }
        catch {
            // ignore
        }
    }
}
function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
function envPositiveInt(name, fallback) {
    const raw = process.env[name];
    if (!raw)
        return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}
/**
 * Exclusive advisory lockfile (`.sim/.lock`) guarding read-modify-write cycles
 * of `.sim/ledger.json`, `.sim/config.json`, and synced instruction files.
 * Includes jittered retry, timeout, and race-safe stale-lock recovery.
 */
export async function withProjectLock(root, fn, options = {}) {
    const timeoutMs = options.timeoutMs ?? envPositiveInt("SIM_LOCK_TIMEOUT_MS", 15_000);
    const staleMs = options.staleMs ?? envPositiveInt("SIM_LOCK_STALE_MS", 30_000);
    const retryMinMs = options.retryMinMs ?? 15;
    const retryMaxMs = options.retryMaxMs ?? 50;
    fs.mkdirSync(simDir(root), { recursive: true });
    const lp = lockPath(root);
    const token = crypto.randomBytes(12).toString("hex");
    const payload = {
        pid: process.pid,
        hostname: os.hostname(),
        createdAt: Date.now(),
        token,
    };
    const payloadText = JSON.stringify(payload) + "\n";
    const deadline = Date.now() + timeoutMs;
    while (true) {
        try {
            const fd = fs.openSync(lp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o644);
            let wrote = false;
            try {
                fs.writeFileSync(fd, payloadText, "utf8");
                wrote = true;
            }
            finally {
                fs.closeSync(fd);
                if (!wrote) {
                    try {
                        fs.unlinkSync(lp);
                    }
                    catch {
                        // ignore
                    }
                }
            }
            break;
        }
        catch (err) {
            const code = err.code;
            if (code !== "EEXIST") {
                throw err;
            }
            let st = null;
            try {
                st = fs.statSync(lp);
            }
            catch {
                continue;
            }
            const existing = parseLockPayload(lp);
            if (isLockStale(st, existing, staleMs)) {
                tryRecoverStaleLock(lp, st.ino, existing?.token, staleMs);
                continue;
            }
            if (Date.now() >= deadline) {
                const owner = existing ? ` (held by pid ${existing.pid} on ${existing.hostname})` : "";
                throw new SimError(`timed out waiting for lock ${SIM_DIR}/${LOCK_FILE} after ${timeoutMs}ms${owner}; ` +
                    `if no other sim process is running, remove ${SIM_DIR}/${LOCK_FILE}`);
            }
            const delay = retryMinMs + Math.floor(Math.random() * Math.max(1, retryMaxMs - retryMinMs + 1));
            await sleepMs(delay);
        }
    }
    try {
        return await fn();
    }
    finally {
        const current = parseLockPayload(lp);
        // Only unlink if we can positively confirm this lockfile still belongs to us.
        // Never unlink when `current === null`, as another holder may have just created
        // a fresh 0-byte lockfile after stale recovery and not yet written its payload.
        if (current && current.token === token) {
            try {
                fs.unlinkSync(lp);
            }
            catch {
                // ignore if already removed
            }
        }
    }
}
// --------------------------------------------------------------------------- config
export function defaultConfig(project = "") {
    return {
        ...DEFAULT_CONFIG,
        project,
        meta_fields: [...DEFAULT_CONFIG.meta_fields],
        tools_ignore: [...DEFAULT_CONFIG.tools_ignore],
        sync_targets: DEFAULT_CONFIG.sync_targets.map((t) => ({ ...t })),
    };
}
function normDir(value, key) {
    if (typeof value !== "string") {
        throw new SimError(`config.${key} must be a string`);
    }
    let v = value.trim().replace(/\\/g, "/");
    if (v === "") {
        return "";
    }
    if (path.isAbsolute(v) || v.startsWith("/") || v.split("/").includes("..")) {
        throw new SimError(`config.${key} must be a path relative to the project root`);
    }
    v = path.posix.normalize(v).replace(/\/+$/, "");
    if (v === "." || v === "") {
        throw new SimError(`config.${key} must be a subdirectory, not the project root itself`);
    }
    return v;
}
function isStrictInt(value) {
    return typeof value === "number" && Number.isInteger(value);
}
export function validateConfig(cfg) {
    if (typeof cfg !== "object" || cfg === null || Array.isArray(cfg)) {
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
    let meta = raw.meta_fields;
    if (typeof meta === "string") {
        meta = meta
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
    }
    if (!Array.isArray(meta) || !meta.every((m) => typeof m === "string" && m.trim().length > 0)) {
        throw new SimError("config.meta_fields must be a list of non-empty strings");
    }
    const metaFields = Array.from(new Set(meta.map((m) => m.trim())));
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
    const cap = raw.push_max_chars;
    if (!isStrictInt(cap) || cap < 0) {
        throw new SimError("config.push_max_chars must be a non-negative integer (0 = pull pointer only)");
    }
    if (typeof raw.auto_sync_on_write !== "boolean") {
        throw new SimError("config.auto_sync_on_write must be true or false");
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
    for (let t of targets) {
        if (typeof t === "string") {
            t = { path: t, mode: "fenced" };
        }
        if (typeof t !== "object" || t === null || Array.isArray(t)) {
            throw new SimError("each config.sync_targets entry needs a non-empty 'path'");
        }
        const obj = t;
        if (typeof obj.path !== "string" || !obj.path.trim()) {
            throw new SimError("each config.sync_targets entry needs a non-empty 'path'");
        }
        const mode = obj.mode === undefined ? "fenced" : obj.mode;
        if (typeof mode !== "string" || !SYNC_MODES.includes(mode)) {
            throw new SimError(`sync target ${JSON.stringify(obj.path)}: mode must be one of ${SYNC_MODES.join(", ")}`);
        }
        const relPath = obj.path.trim().replace(/\\/g, "/");
        if (path.isAbsolute(relPath) ||
            relPath.startsWith("/") ||
            relPath.split("/").includes("..") ||
            relPath.endsWith("/")) {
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
        normTargets.push({ path: relPath, mode: mode });
    }
    return {
        version,
        project: raw.project,
        meta_fields: metaFields,
        tools_dir: toolsDir,
        skills_dir: skillsDir,
        tool_gate_mode: raw.tool_gate_mode,
        tools_ignore: [...ignore],
        summary_budget_chars: budget,
        push_max_chars: cap,
        auto_sync_on_write: raw.auto_sync_on_write,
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
