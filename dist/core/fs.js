import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { SimError } from "./errors.js";
export function findPackageRoot(fromMetaUrl) {
    const startDir = path.dirname(fileURLToPath(fromMetaUrl));
    let cur = startDir;
    while (true) {
        if (fs.existsSync(path.join(cur, "package.json"))) {
            return cur;
        }
        const parent = path.dirname(cur);
        if (parent === cur) {
            return path.resolve(startDir, "..");
        }
        cur = parent;
    }
}
/**
 * Resolve symlinks for the deepest existing ancestor of `targetPath` and join
 * the remaining segments, even when the target file does not exist yet.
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
function isWithinRoot(candidate, rootAbs) {
    if (candidate === rootAbs) {
        return true;
    }
    const prefix = rootAbs.endsWith(path.sep) ? rootAbs : rootAbs + path.sep;
    return candidate.startsWith(prefix);
}
const MAX_SYMLINK_HOPS = 40;
function resolveWriteTarget(filePath) {
    // Write through symlinks (e.g. CLAUDE.md -> AGENTS.md stays a symlink and
    // updates the target file instead of replacing the link), following chained links safely.
    let cur = path.resolve(filePath);
    const visited = new Set();
    for (let hop = 0; hop < MAX_SYMLINK_HOPS; hop += 1) {
        const parentResolved = realpathSafe(path.dirname(cur));
        const candidate = path.join(parentResolved, path.basename(cur));
        if (visited.has(candidate)) {
            throw new SimError(`symlink loop detected while resolving ${JSON.stringify(filePath)}`);
        }
        visited.add(candidate);
        try {
            const lst = fs.lstatSync(candidate);
            if (lst.isSymbolicLink()) {
                const target = fs.readlinkSync(candidate);
                cur = path.isAbsolute(target) ? target : path.resolve(path.dirname(candidate), target);
                continue;
            }
        }
        catch {
            // Does not exist yet; parent symlinks are already resolved.
        }
        return realpathSafe(candidate);
    }
    throw new SimError(`too many symlink hops while resolving ${JSON.stringify(filePath)}`);
}
export function safeRelpath(root, rel, what = "path") {
    if (typeof rel !== "string" || !rel.trim()) {
        throw new SimError(`${what} must be a non-empty relative path`);
    }
    const trimmed = rel.trim();
    if (path.isAbsolute(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[A-Za-z]:/.test(trimmed)) {
        throw new SimError(`${what} must be relative to the project root, got ${JSON.stringify(rel)}`);
    }
    const rootAbs = realpathSafe(root);
    const joined = path.join(rootAbs, trimmed);
    const full = realpathSafe(joined);
    if (!isWithinRoot(full, rootAbs)) {
        throw new SimError(`${what} escapes the project root: ${JSON.stringify(rel)}`);
    }
    // Also validate the write target so dangling symlinks inside root cannot escape on write.
    const writeTarget = resolveWriteTarget(joined);
    if (!isWithinRoot(writeTarget, rootAbs)) {
        throw new SimError(`${what} escapes the project root: ${JSON.stringify(rel)}`);
    }
    return path.join(root, path.normalize(trimmed));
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
export function readOptional(filePath) {
    if (!fs.existsSync(filePath))
        return null;
    return fs.readFileSync(filePath, "utf8");
}
export function isExistingFile(filePath) {
    try {
        return fs.statSync(filePath).isFile();
    }
    catch {
        return false;
    }
}
export function fileSize(filePath) {
    try {
        const st = fs.statSync(filePath);
        return st.isFile() ? st.size : null;
    }
    catch {
        return null;
    }
}
