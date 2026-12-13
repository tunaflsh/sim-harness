import * as fs from "node:fs";
import * as path from "node:path";
import { loadConfig } from "../config.js";
import { SimError, SyncError } from "../core/errors.js";
import { codeFenceRanges, newlineOf, replaceFencedSpans, searchOutside } from "../core/fenced.js";
import { atomicWrite, fileSize, readOptional, realpathSafe, safeRelpath } from "../core/fs.js";
import { escapeRegex, normalizeSlashes } from "../core/utils.js";
import { renderStaticPointer } from "../ledger/render.js";
export const START = "<!-- SIM:START -->";
export const END = "<!-- SIM:END -->";
// Common instruction-file caps across coding-agent harnesses.
export const TRUNCATE_BYTES = 24_000; // per-file cap (24 KB / 24,000 bytes)
export const CONTEXT_TOKEN_LIMIT = 20_000; // aggregate always-on instruction files budget
export const CHARS_PER_TOKEN = 4; // rough estimate for warnings
const START_PATTERN = `^[ \\t]*${escapeRegex(START)}[ \\t]*\\r?$`;
const END_PATTERN = `^[ \\t]*${escapeRegex(END)}[ \\t]*\\r?$`;
export function renderBlock(body, newline = "\n") {
    const normalized = body.replace(/\r\n/g, "\n").replace(/\n+$/, "");
    const lines = [START, ...normalized.split("\n"), END];
    return lines.join(newline);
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
const LEADING_FRONTMATTER_RE = /^(\uFEFF?---\r?\n[\s\S]*?\r?\n---)(?:\r?\n|$)/;
export function applyFenced(text, body) {
    const nl = text ? newlineOf(text) : "\n";
    const block = renderBlock(body, nl);
    const spans = findSpans(text);
    if (spans.length === 0) {
        if (!text.trim()) {
            return block + nl;
        }
        const fmMatch = LEADING_FRONTMATTER_RE.exec(text);
        if (fmMatch) {
            const fm = fmMatch[1];
            const rest = text.slice(fmMatch[0].length).replace(/^[\r\n]+/, "");
            if (!rest) {
                return fm + nl + nl + block + nl;
            }
            const restWithTail = rest.endsWith("\n") ? rest : rest + nl;
            return fm + nl + nl + block + nl + nl + restWithTail;
        }
        const hasBom = text.startsWith("\uFEFF");
        const content = (hasBom ? text.slice(1) : text).replace(/^[\r\n]+/, "");
        const contentWithTail = content.endsWith("\n") ? content : content + nl;
        return (hasBom ? "\uFEFF" : "") + block + nl + nl + contentWithTail;
    }
    return replaceFencedSpans(text, spans, block);
}
export function syncTarget(root, targetPath, body) {
    if (typeof targetPath !== "string" || !targetPath.trim()) {
        throw new SimError("sync target must be a non-empty relative file path");
    }
    const relPosix = normalizeSlashes(targetPath.trim());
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
        const full = path.join(root, path.normalize(targetPath));
        const size = fileSize(full);
        if (size !== null && size > TRUNCATE_BYTES) {
            let blockPastCap = true;
            try {
                const text = readOptional(full);
                if (text !== null) {
                    const spans = findSpans(text);
                    if (spans.length > 0) {
                        const blockEndBytes = Buffer.byteLength(text.slice(0, spans[0][1]), "utf8");
                        blockPastCap = blockEndBytes > TRUNCATE_BYTES;
                    }
                }
            }
            catch {
                // Malformed block; fall back to conservative warning.
            }
            msgs.push(blockPastCap
                ? `${targetPath} is ${(size / 1000).toFixed(1)} KB (> 24 KB / 24,000 bytes): coding-agent harnesses commonly ` +
                    "truncate instruction files beyond 24,000 bytes, so the SIM block may not reach agents. " +
                    "Trim the file or move the SIM block to the top."
                : `${targetPath} is ${(size / 1000).toFixed(1)} KB (> 24 KB / 24,000 bytes): coding-agent harnesses commonly ` +
                    "truncate instruction files beyond 24,000 bytes. The SIM block is near the top, but content after 24,000 bytes may be truncated; trim the file.");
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
            "to path pointers. Trim them; agents can still pull the briefing via the `summary` MCP tool or `sim summary`.");
    }
    return msgs;
}
