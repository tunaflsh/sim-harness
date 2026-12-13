import * as fs from "node:fs";
import * as path from "node:path";
import {} from "../config.js";
import { SimError } from "../core/errors.js";
import { runGit } from "../core/git.js";
import { normalizeSlashes } from "../core/utils.js";
export const SCRIPT_EXTENSIONS = new Set([
    ".py",
    ".sh",
    ".bash",
    ".zsh",
    ".fish",
    ".js",
    ".mjs",
    ".cjs",
    ".ts",
    ".mts",
    ".cts",
    ".rb",
    ".pl",
    ".ps1",
    ".lua",
    ".php",
    ".r",
    ".jl",
    ".tcl",
    ".awk",
    ".bat",
    ".cmd",
]);
export const PROJECT_MANIFESTS = new Set([
    "build.gradle",
    "build.gradle.kts",
    "settings.gradle",
    "settings.gradle.kts",
    "pom.xml",
    "Cargo.toml",
    "go.mod",
    "CMakeLists.txt",
    "meson.build",
    "pyproject.toml",
    "package.json",
]);
export const IGNORED_NAMES = new Set(["__pycache__", "__init__.py", "node_modules", "LICENSE", "Makefile"]);
export const IGNORED_SUFFIXES = [".md", ".pyc", ".pyo", ".swp", ".swo", ".bak", ".orig", ".tmp", "~"];
function globToRegExp(pattern) {
    let regex = "^";
    let i = 0;
    const n = pattern.length;
    while (i < n) {
        const ch = pattern[i];
        i += 1;
        if (ch === "*") {
            regex += ".*";
        }
        else if (ch === "?") {
            regex += ".";
        }
        else if (ch === "[") {
            let j = i;
            if (j < n && (pattern[j] === "!" || pattern[j] === "^")) {
                j += 1;
            }
            if (j < n && pattern[j] === "]") {
                j += 1;
            }
            while (j < n && pattern[j] !== "]") {
                j += 1;
            }
            if (j >= n) {
                regex += "\\[";
            }
            else {
                let stuff = pattern.slice(i, j).replace(/\\/g, "\\\\").replace(/\]/g, "\\]");
                if (stuff.startsWith("!")) {
                    stuff = "^" + stuff.slice(1);
                }
                regex += `[${stuff}]`;
                i = j + 1;
            }
        }
        else {
            regex += ch.replace(/[.+^${}()|\\]/g, "\\$&");
        }
    }
    regex += "$";
    try {
        return new RegExp(regex);
    }
    catch (err) {
        throw new SimError(`invalid tools_ignore glob pattern ${JSON.stringify(pattern)}: ${err.message}`);
    }
}
function isIgnored(name, ignoreGlobs) {
    if (name.startsWith(".") || IGNORED_NAMES.has(name)) {
        return true;
    }
    if (name.toUpperCase().startsWith("README") || IGNORED_SUFFIXES.some((s) => name.endsWith(s))) {
        return true;
    }
    return ignoreGlobs.some((pat) => globToRegExp(pat).test(name));
}
function isExecutable(st) {
    return Boolean(st.mode & 0o111);
}
function hasShebang(filePath) {
    let fd = null;
    try {
        fd = fs.openSync(filePath, "r");
        const buf = Buffer.alloc(2);
        const bytes = fs.readSync(fd, buf, 0, 2, 0);
        return bytes === 2 && buf[0] === 0x23 && buf[1] === 0x21; // "#!"
    }
    catch {
        return false;
    }
    finally {
        if (fd !== null) {
            try {
                fs.closeSync(fd);
            }
            catch {
                // ignore
            }
        }
    }
}
function isToolFile(filePath, st) {
    if (isExecutable(st)) {
        return true;
    }
    const ext = path.extname(filePath).toLowerCase();
    if (SCRIPT_EXTENSIONS.has(ext)) {
        return true;
    }
    return hasShebang(filePath);
}
function isToolDir(dirPath) {
    let entries;
    try {
        entries = fs.readdirSync(dirPath, { withFileTypes: true });
    }
    catch {
        return false;
    }
    for (const e of entries) {
        if (e.name.startsWith(".")) {
            continue;
        }
        const full = path.join(dirPath, e.name);
        let st;
        try {
            st = fs.statSync(full);
        }
        catch {
            continue;
        }
        if (!st.isFile()) {
            continue;
        }
        if (e.name === "__main__.py" || PROJECT_MANIFESTS.has(e.name) || isExecutable(st)) {
            return true;
        }
    }
    return false;
}
export function toolName(entry) {
    const ext = path.extname(entry);
    if (ext && ext.length < entry.length) {
        return entry.slice(0, -ext.length);
    }
    return entry;
}
export function getStagedToolEntries(root, toolsDir) {
    const inside = runGit(root, ["rev-parse", "--is-inside-work-tree"], undefined, { timeout: 10_000 });
    if (inside.missingGit || !inside.ok || inside.stdout !== "true") {
        throw new SimError("staged tool check requires a git repository");
    }
    const diff = runGit(root, ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR", "--relative", "--", toolsDir], undefined, { timeout: 10_000, trim: false });
    if (diff.missingGit || !diff.ok) {
        const detail = diff.stderr.trim() || "git diff --cached failed";
        throw new SimError(`failed to inspect staged files: ${detail}`);
    }
    const prefix = normalizeSlashes(toolsDir).replace(/\/+$/, "") + "/";
    const entries = new Set();
    for (const rawPath of diff.stdout.split("\0")) {
        if (!rawPath)
            continue;
        const norm = normalizeSlashes(rawPath);
        if (!norm.startsWith(prefix))
            continue;
        const rest = norm.slice(prefix.length);
        const topEntry = rest.split("/")[0];
        if (topEntry) {
            entries.add(topEntry);
        }
    }
    return entries;
}
export function getStagedSkillStems(root, skillsDir) {
    const inside = runGit(root, ["rev-parse", "--is-inside-work-tree"], undefined, { timeout: 10_000 });
    if (inside.missingGit || !inside.ok || inside.stdout !== "true") {
        throw new SimError("staged tool check requires a git repository");
    }
    const diff = runGit(root, ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR", "--relative", "--", skillsDir], undefined, { timeout: 10_000, trim: false });
    if (diff.missingGit || !diff.ok) {
        const detail = diff.stderr.trim() || "git diff --cached failed";
        throw new SimError(`failed to inspect staged files: ${detail}`);
    }
    const prefix = normalizeSlashes(skillsDir).replace(/\/+$/, "") + "/";
    const stems = new Set();
    for (const rawPath of diff.stdout.split("\0")) {
        if (!rawPath)
            continue;
        const norm = normalizeSlashes(rawPath);
        if (!norm.startsWith(prefix))
            continue;
        const rest = norm.slice(prefix.length);
        const parts = rest.split("/");
        const stem = parts[0];
        if (stem && !stem.startsWith(".") && parts.length >= 2) {
            stems.add(stem);
        }
    }
    return stems;
}
export function discoverSkills(root, skillsDir, onlyStems) {
    if (!skillsDir) {
        return [];
    }
    const absDir = path.join(root, skillsDir);
    if (onlyStems) {
        const sorted = [...onlyStems].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const found = [];
        for (const stem of sorted) {
            if (!stem || stem.startsWith("."))
                continue;
            const skillDir = path.join(absDir, stem);
            try {
                if (!fs.statSync(skillDir).isDirectory())
                    continue;
            }
            catch {
                continue;
            }
            found.push({ name: stem, skillPath: `${skillsDir}/${stem}/SKILL.md` });
        }
        return found;
    }
    let dirEntries;
    try {
        if (!fs.statSync(absDir).isDirectory()) {
            return [];
        }
        dirEntries = fs.readdirSync(absDir, { withFileTypes: true });
    }
    catch {
        return [];
    }
    dirEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const found = [];
    for (const entry of dirEntries) {
        if (entry.name.startsWith("."))
            continue;
        const full = path.join(absDir, entry.name);
        let st;
        try {
            st = fs.statSync(full);
        }
        catch {
            continue;
        }
        if (!st.isDirectory())
            continue;
        const skillAbs = path.join(full, "SKILL.md");
        if (!fs.existsSync(skillAbs))
            continue;
        found.push({ name: entry.name, skillPath: `${skillsDir}/${entry.name}/SKILL.md` });
    }
    return found;
}
export function discoverTools(root, cfg, onlyEntries) {
    const toolsDir = cfg.tools_dir || "";
    if (!toolsDir) {
        return [];
    }
    const absDir = path.join(root, toolsDir);
    let dirEntries;
    try {
        if (!fs.statSync(absDir).isDirectory()) {
            return [];
        }
        dirEntries = fs.readdirSync(absDir, { withFileTypes: true });
    }
    catch {
        return [];
    }
    dirEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const ignore = cfg.tools_ignore ?? [];
    const found = [];
    for (const entry of dirEntries) {
        if (onlyEntries && !onlyEntries.has(entry.name)) {
            continue;
        }
        if (isIgnored(entry.name, ignore)) {
            continue;
        }
        const full = path.join(absDir, entry.name);
        let st;
        try {
            st = fs.statSync(full);
        }
        catch {
            // dangling symlink etc.
            continue;
        }
        let name;
        if (st.isDirectory()) {
            if (!isToolDir(full)) {
                continue;
            }
            name = entry.name;
        }
        else if (st.isFile()) {
            if (!isToolFile(full, st)) {
                continue;
            }
            name = toolName(entry.name);
        }
        else {
            continue;
        }
        found.push({ name, relPath: `${toolsDir}/${entry.name}` });
    }
    return found;
}
