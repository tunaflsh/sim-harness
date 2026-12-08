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
export function safeRelpath(root, rel, what = "path") {
    if (typeof rel !== "string" || !rel.trim()) {
        throw new SimError(`${what} must be a non-empty relative path`);
    }
    const trimmed = rel.trim();
    if (path.isAbsolute(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[A-Za-z]:/.test(trimmed)) {
        throw new SimError(`${what} must be relative to the project root, got ${JSON.stringify(rel)}`);
    }
    const rootAbs = realpathSafe(root);
    const full = realpathSafe(path.join(rootAbs, trimmed));
    if (full !== rootAbs && !full.startsWith(rootAbs + path.sep)) {
        throw new SimError(`${what} escapes the project root: ${JSON.stringify(rel)}`);
    }
    return path.join(root, path.normalize(trimmed));
}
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
