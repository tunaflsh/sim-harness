import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { atomicWrite, loadConfig, realpathSafe, safeRelpath, SIM_DIR, SimError, VCS_MODES, } from "./config.js";
import { renderStaticPointer } from "./ledger.js";
export const START = "<!-- SIM:START -->";
export const END = "<!-- SIM:END -->";
export const EXCLUDE_LINE = ".sim/";
export const EXCLUDE_COMMENT = "# sim-harness: keep SIM ledger local (vcs_mode=local)";
export const HOOK_START = "# SIM:PRE-COMMIT:START";
export const HOOK_END = "# SIM:PRE-COMMIT:END";
// Common instruction-file caps across coding-agent harnesses.
export const TRUNCATE_BYTES = 24_000; // per-file cap (24 KB / 24,000 bytes)
export const CONTEXT_TOKEN_LIMIT = 20_000; // aggregate always-on instruction files budget
export const CHARS_PER_TOKEN = 4; // rough estimate for warnings
function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
const START_PATTERN = `^[ \\t]*${escapeRegex(START)}[ \\t]*\\r?$`;
const END_PATTERN = `^[ \\t]*${escapeRegex(END)}[ \\t]*\\r?$`;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*?)\r?$/gm;
export class SyncError extends SimError {
    results;
    constructor(message, results) {
        super(message);
        this.name = "SyncError";
        if (results) {
            this.results = results;
        }
    }
}
// --------------------------------------------------------------------------- block ops
function codeFenceRanges(text) {
    const ranges = [];
    let opening = null;
    const rx = new RegExp(FENCE_RE.source, "gm");
    let m;
    while ((m = rx.exec(text)) !== null) {
        const fence = m[1];
        const info = m[2];
        if (opening === null) {
            if (fence[0] === "`" && info.includes("`")) {
                continue; // not a CommonMark fence opener
            }
            opening = { start: m.index, fence };
        }
        else if (fence[0] === opening.fence[0] && fence.length >= opening.fence.length && !info.trim()) {
            ranges.push([opening.start, m.index + m[0].length]);
            opening = null;
        }
    }
    return ranges;
}
function inRanges(pos, ranges) {
    return ranges.some(([s, e]) => s <= pos && pos < e);
}
function searchOutside(pattern, text, pos, fences) {
    const rx = new RegExp(pattern, "gm");
    rx.lastIndex = pos;
    while (true) {
        const m = rx.exec(text);
        if (!m)
            return null;
        if (!inRanges(m.index, fences)) {
            return { start: m.index, end: m.index + m[0].length };
        }
        rx.lastIndex = m.index + m[0].length;
    }
}
export function renderBlock(body, newline = "\n") {
    const normalized = body.replace(/\r\n/g, "\n").replace(/\n+$/, "");
    const lines = [START, ...normalized.split("\n"), END];
    return lines.join(newline);
}
function newlineOf(text) {
    return text.includes("\r\n") ? "\r\n" : "\n";
}
function findSpans(text) {
    const spans = [];
    const fences = codeFenceRanges(text);
    let pos = 0;
    while (true) {
        const m = searchOutside(START_PATTERN, text, pos, fences);
        if (!m)
            return spans;
        const e = searchOutside(END_PATTERN, text, m.end, fences);
        if (!e) {
            throw new SyncError(`found ${START} without a matching ${END}; fix the file manually`);
        }
        let end = e.end;
        if (end > 0 && text[end - 1] === "\r") {
            end -= 1;
        }
        spans.push([m.start, end]);
        pos = end;
    }
}
export function extractBlock(text) {
    const spans = findSpans(text);
    if (spans.length === 0)
        return null;
    const [s, e] = spans[0];
    const inner = text.slice(s, e);
    const nl = newlineOf(inner);
    const lines = inner.split(nl);
    return lines.slice(1, -1).join(nl);
}
export function applyFenced(text, body) {
    const nl = text ? newlineOf(text) : "\n";
    const block = renderBlock(body, nl);
    const spans = findSpans(text);
    if (spans.length === 0) {
        if (!text.trim()) {
            return block + nl;
        }
        return text.replace(/[\r\n]+$/, "") + nl + nl + block + nl;
    }
    const [s0, e0] = spans[0];
    let out = text.slice(0, s0) + block;
    let cursor = e0;
    for (const [s, e] of spans.slice(1)) {
        out += text.slice(cursor, s);
        cursor = e;
        if (text.startsWith("\r\n", cursor)) {
            cursor += 2;
        }
        else if (text.startsWith("\n", cursor)) {
            cursor += 1;
        }
    }
    out += text.slice(cursor);
    return out;
}
function readOptional(filePath) {
    if (!fs.existsSync(filePath))
        return null;
    return fs.readFileSync(filePath, "utf8");
}
export function syncTarget(root, targetPath, body) {
    if (typeof targetPath !== "string" || !targetPath.trim()) {
        throw new SimError("sync target must be a non-empty relative file path");
    }
    const relPosix = targetPath.trim().replace(/\\/g, "/");
    if (relPosix === "." || relPosix.endsWith("/") || relPosix.endsWith("/.")) {
        throw new SimError(`sync target ${JSON.stringify(targetPath)} must be a relative file path inside the project`);
    }
    const fullPath = safeRelpath(root, targetPath, "sync target");
    try {
        if (fs.statSync(fullPath).isDirectory()) {
            throw new SyncError(`${targetPath} is a directory, not a file`);
        }
    }
    catch (err) {
        if (err instanceof SyncError)
            throw err;
    }
    const current = readOptional(fullPath);
    const nextText = applyFenced(current ?? "", body);
    if (current === nextText) {
        return "unchanged";
    }
    atomicWrite(fullPath, nextText);
    return current === null ? "created" : "updated";
}
function fileSize(filePath) {
    try {
        const st = fs.statSync(filePath);
        return st.isFile() ? st.size : null;
    }
    catch {
        return null;
    }
}
/**
 * Deduplicated real paths of peer instruction files commonly loaded into agent
 * context every turn (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, plus any configured
 * `cfg.sync_targets`).
 */
function alwaysOnFiles(root, cfg) {
    const candidates = [
        { label: "AGENTS.md", full: path.join(root, "AGENTS.md") },
        { label: "CLAUDE.md", full: path.join(root, "CLAUDE.md") },
        { label: "GEMINI.md", full: path.join(root, "GEMINI.md") },
        ...cfg.sync_targets.map((targetPath) => ({
            label: targetPath,
            full: path.join(root, path.normalize(targetPath)),
        })),
    ];
    const seen = new Set();
    const unique = [];
    for (const { label, full } of candidates) {
        if (fileSize(full) === null)
            continue;
        const real = realpathSafe(full);
        if (!seen.has(real)) {
            seen.add(real);
            unique.push({ label, real });
        }
    }
    return unique;
}
/**
 * Warn when instruction files are large enough that coding-agent harnesses may
 * truncate per-file content (> 24 KB / 24,000 bytes) or demote aggregate
 * always-on instruction files (> ~20k tokens) to path pointers.
 */
export function contextWarnings(root, cfg) {
    const msgs = [];
    for (const targetPath of cfg.sync_targets) {
        const size = fileSize(path.join(root, path.normalize(targetPath)));
        if (size !== null && size > TRUNCATE_BYTES) {
            msgs.push(`${targetPath} is ${(size / 1000).toFixed(1)} KB (> 24 KB / 24,000 bytes): coding-agent harnesses commonly ` +
                "truncate instruction files beyond 24,000 bytes, so the SIM block may not reach agents. " +
                "Trim the file or move the SIM block near the top.");
        }
    }
    const files = alwaysOnFiles(root, cfg);
    let totalBytes = 0;
    for (const f of files) {
        totalBytes += fileSize(f.real) ?? 0;
    }
    const tokens = Math.floor(totalBytes / CHARS_PER_TOKEN);
    if (tokens > CONTEXT_TOKEN_LIMIT) {
        const names = files.map((f) => f.label).join(", ");
        msgs.push(`Instruction files (${names}) total ~${tokens} tokens ` +
            `(> ${CONTEXT_TOKEN_LIMIT}): harnesses commonly truncate or demote oversized always-on instruction files ` +
            "to path pointers. Trim them; agents can still pull the briefing via the `sim` MCP tool or `sim summary`.");
    }
    return msgs;
}
export function syncAll(root, cfg) {
    const config = cfg ?? loadConfig(root);
    const body = renderStaticPointer(config);
    const results = [];
    const errors = [];
    for (const targetPath of config.sync_targets) {
        try {
            results.push([targetPath, syncTarget(root, targetPath, body)]);
        }
        catch (err) {
            const msg = err.message;
            results.push([targetPath, `error: ${msg}`]);
            errors.push(`${targetPath}: ${msg}`);
        }
    }
    if (errors.length > 0) {
        throw new SyncError("sync failed for " + errors.join("; "), results);
    }
    return results;
}
// --------------------------------------------------------------------------- VCS & git hook
function runGit(root, args) {
    const res = spawnSync("git", args, {
        cwd: root,
        encoding: "utf8",
        timeout: 10_000,
    });
    if (res.error || res.status !== 0) {
        return null;
    }
    return res.stdout.trim();
}
export function gitExcludePath(root, options = {}) {
    const useGit = options.useGitBinary ?? true;
    if (useGit) {
        const out = runGit(root, ["rev-parse", "--git-path", "info/exclude"]);
        if (out) {
            return path.isAbsolute(out) ? out : path.normalize(path.join(root, out));
        }
        // Check if git binary exists; if git exists and said not a repo, return null.
        const check = spawnSync("git", ["--version"], { encoding: "utf8", timeout: 5000 });
        if (!check.error && check.status === 0) {
            return null;
        }
    }
    let cur = path.resolve(root);
    while (true) {
        const dot = path.join(cur, ".git");
        try {
            const st = fs.statSync(dot);
            if (st.isDirectory()) {
                return path.join(dot, "info", "exclude");
            }
            if (st.isFile()) {
                const first = fs.readFileSync(dot, "utf8").split(/\r?\n/)[0].trim();
                if (first.startsWith("gitdir:")) {
                    let gd = first.slice("gitdir:".length).trim();
                    gd = path.isAbsolute(gd) ? gd : path.join(cur, gd);
                    const commonFile = path.join(gd, "commondir");
                    if (fs.existsSync(commonFile) && fs.statSync(commonFile).isFile()) {
                        const cd = fs.readFileSync(commonFile, "utf8").split(/\r?\n/)[0].trim();
                        if (cd) {
                            gd = path.isAbsolute(cd) ? cd : path.normalize(path.join(gd, cd));
                        }
                    }
                    return path.join(gd, "info", "exclude");
                }
            }
        }
        catch {
            // not here
        }
        const parent = path.dirname(cur);
        if (parent === cur) {
            return null;
        }
        cur = parent;
    }
}
export function configureVcs(root, mode, options = {}) {
    if (!VCS_MODES.includes(mode)) {
        throw new SimError(`vcs_mode must be one of ${VCS_MODES.join(", ")}`);
    }
    const msgs = [];
    const excludePath = gitExcludePath(root, options);
    if (excludePath === null) {
        if (mode === "local") {
            msgs.push("warning: not inside a git repository; vcs_mode=local has nothing to exclude");
        }
        return msgs;
    }
    const current = readOptional(excludePath) ?? "";
    const lines = current ? current.split(/\r?\n/) : [];
    if (lines.length > 0 && lines[lines.length - 1] === "") {
        lines.pop();
    }
    const hasEntry = lines.some((ln) => [".sim/", ".sim", "/.sim/", "/.sim"].includes(ln.trim()));
    if (mode === "local") {
        if (hasEntry) {
            return msgs;
        }
        let next = current;
        if (next && !next.endsWith("\n")) {
            next += "\n";
        }
        next += `${EXCLUDE_COMMENT}\n${EXCLUDE_LINE}\n`;
        atomicWrite(excludePath, next);
        msgs.push(`added ${EXCLUDE_LINE} to ${path.relative(root, excludePath)}`);
        const tracked = runGit(root, ["ls-files", "--", SIM_DIR]);
        if (tracked) {
            msgs.push("warning: .sim/ is already tracked by git; run `git rm -r --cached .sim` to stop tracking it");
        }
        return msgs;
    }
    // tracked: remove only the block sim-harness added
    const out = [];
    let i = 0;
    let changed = false;
    while (i < lines.length) {
        if (lines[i].trim() === EXCLUDE_COMMENT) {
            changed = true;
            if (i + 1 < lines.length && lines[i + 1].trim() === EXCLUDE_LINE) {
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        out.push(lines[i]);
        i += 1;
    }
    if (changed) {
        atomicWrite(excludePath, out.length > 0 ? out.join("\n") + "\n" : "");
        msgs.push(`removed sim-harness ${EXCLUDE_LINE} entry from ${path.relative(root, excludePath)}`);
    }
    else if (hasEntry) {
        msgs.push(`warning: ${path.relative(root, excludePath)} excludes .sim/ (not added by sim-harness); left untouched`);
    }
    return msgs;
}
// --------------------------------------------------------------------------- Git pre-commit hook
function shellSingleQuote(value) {
    return `'${value.replace(/'/g, "'\\''")}'`;
}
function defaultCliFallbackPath() {
    const here = path.dirname(fileURLToPath(import.meta.url));
    return path.join(here, "cli.js");
}
export function renderPreCommitBlock(options = {}) {
    const projectFlag = options.projectRel ? ` -C ${shellSingleQuote(options.projectRel)}` : "";
    const args = `${projectFlag} check-tools --staged --strict`;
    const fallback = options.fallbackCliPath ?? defaultCliFallbackPath();
    return [
        HOOK_START,
        "# Managed by sim-harness: verify staged tools have matching SKILL.md docs.",
        'if [ -n "${SIM_CLI_PATH:-}" ] && [ -f "$SIM_CLI_PATH" ]; then',
        `  node "$SIM_CLI_PATH"${args} || exit $?`,
        "elif command -v sim >/dev/null 2>&1; then",
        `  sim${args} || exit $?`,
        `elif [ -f ${shellSingleQuote(fallback)} ]; then`,
        `  node ${shellSingleQuote(fallback)}${args} || exit $?`,
        "fi",
        HOOK_END,
    ].join("\n");
}
const HOOK_START_RE = new RegExp(`^[ \\t]*${escapeRegex(HOOK_START)}[ \\t]*\\r?$`, "gm");
const HOOK_END_RE = new RegExp(`^[ \\t]*${escapeRegex(HOOK_END)}[ \\t]*\\r?$`, "gm");
const POSIX_SHELLS = new Set(["sh", "bash", "dash", "zsh", "ksh", "ash", "mksh"]);
function shebangInterpreter(firstLine) {
    if (!firstLine.startsWith("#!")) {
        return null;
    }
    const tokens = firstLine.slice(2).trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
        return "";
    }
    const firstBase = path.posix.basename(tokens[0].replace(/\\/g, "/"));
    if (firstBase === "env") {
        for (let i = 1; i < tokens.length; i++) {
            const tok = tokens[i];
            if (tok.startsWith("-") || tok.includes("=")) {
                continue;
            }
            return path.posix.basename(tok.replace(/\\/g, "/"));
        }
        return "";
    }
    return firstBase;
}
function findHookSpans(text) {
    const spans = [];
    const startRx = new RegExp(HOOK_START_RE.source, "gm");
    const endRx = new RegExp(HOOK_END_RE.source, "gm");
    let pos = 0;
    while (true) {
        startRx.lastIndex = pos;
        const m = startRx.exec(text);
        if (!m)
            return spans;
        endRx.lastIndex = m.index + m[0].length;
        const e = endRx.exec(text);
        if (!e) {
            throw new SyncError(`found ${HOOK_START} without a matching ${HOOK_END} in pre-commit hook; fix it manually`);
        }
        const end = e.index + e[0].length;
        spans.push([m.index, end]);
        pos = end;
    }
}
export function applyPreCommitHook(existing, block) {
    if (existing === null || !existing.trim()) {
        return `#!/bin/sh\n\n${block}\n`;
    }
    const text = existing.replace(/\r\n/g, "\n");
    const firstNl = text.indexOf("\n");
    const firstLine = firstNl === -1 ? text : text.slice(0, firstNl);
    const interp = shebangInterpreter(firstLine);
    if (interp !== null && !POSIX_SHELLS.has(interp)) {
        throw new SimError(`existing pre-commit hook uses non-shell interpreter (${firstLine.trim()}); ` +
            "invoke `sim check-tools --staged --strict` from that hook manually instead");
    }
    const spans = findHookSpans(text);
    if (spans.length === 0) {
        if (interp !== null) {
            const rest = firstNl === -1 ? "" : text.slice(firstNl + 1).replace(/^\n+/, "");
            if (!rest.trim()) {
                return `${firstLine}\n\n${block}\n`;
            }
            return `${firstLine}\n\n${block}\n\n${rest.replace(/\n+$/, "")}\n`;
        }
        const body = text.replace(/^\n+/, "").replace(/\n+$/, "");
        return `${block}\n\n${body}\n`;
    }
    const [s0, e0] = spans[0];
    let out = text.slice(0, s0) + block;
    let cursor = e0;
    for (const [s, e] of spans.slice(1)) {
        out += text.slice(cursor, s);
        cursor = e;
        if (text.startsWith("\n", cursor)) {
            cursor += 1;
        }
    }
    out += text.slice(cursor);
    return out;
}
/**
 * Idempotently install a fenced `sim check-tools --staged --strict` block into
 * the repository's `pre-commit` hook (preserving any existing hook content).
 */
export function installGitHook(root, options = {}) {
    const hookRelOrAbs = runGit(root, ["rev-parse", "--git-path", "hooks/pre-commit"]);
    if (!hookRelOrAbs) {
        throw new SimError("not inside a git repository; cannot install pre-commit hook");
    }
    const hookPath = path.isAbsolute(hookRelOrAbs) ? hookRelOrAbs : path.normalize(path.join(root, hookRelOrAbs));
    const topLevel = runGit(root, ["rev-parse", "--show-toplevel"]);
    let projectRel = "";
    if (topLevel) {
        const rel = path.relative(realpathSafe(topLevel), realpathSafe(root));
        if (rel && rel !== "." && !rel.startsWith("..")) {
            projectRel = rel.replace(/\\/g, "/");
        }
    }
    const block = renderPreCommitBlock({ projectRel, fallbackCliPath: options.fallbackCliPath });
    const current = readOptional(hookPath);
    const next = applyPreCommitHook(current, block);
    let alreadyExecutable = false;
    let existingMode = 0o755;
    if (current !== null) {
        try {
            existingMode = fs.statSync(hookPath).mode & 0o7777;
            alreadyExecutable = Boolean(existingMode & 0o100);
        }
        catch {
            alreadyExecutable = false;
        }
    }
    if (current === next && alreadyExecutable) {
        return { path: hookPath, status: "unchanged" };
    }
    atomicWrite(hookPath, next);
    fs.chmodSync(hookPath, current === null ? 0o755 : existingMode | 0o111);
    return { path: hookPath, status: current === null ? "created" : "updated" };
}
