import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWrite, loadConfig, SIM_DIR, SimError } from "./config.js";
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
export const IGNORED_NAMES = new Set(["__pycache__", "__init__.py", "node_modules", "LICENSE", "Makefile"]);
export const IGNORED_SUFFIXES = [".md", ".pyc", ".pyo", ".swp", ".swo", ".bak", ".orig", ".tmp", "~"];
export const SKILL_FILE = "SKILL.md";
export const SKILL_DRAFTS_DIR = `${SIM_DIR}/skill-drafts`;
export class ToolReport {
    enabled;
    staged;
    tools_dir;
    skills_dir;
    tools;
    promoted;
    orphan_drafts;
    constructor(opts) {
        this.enabled = opts.enabled;
        this.staged = Boolean(opts.staged);
        this.tools_dir = opts.tools_dir;
        this.skills_dir = opts.skills_dir;
        this.tools = opts.tools ? [...opts.tools] : [];
        this.promoted = opts.promoted ? [...opts.promoted] : [];
        this.orphan_drafts = opts.orphan_drafts ? [...opts.orphan_drafts] : [];
    }
    get ok() {
        return this.tools.every((t) => t.ok);
    }
    get registered() {
        return this.tools.filter((t) => t.ok);
    }
    get failing() {
        return this.tools.filter((t) => !t.ok);
    }
    failureMessage() {
        const bad = this.failing;
        if (bad.length === 0) {
            return "";
        }
        const names = bad
            .map((t) => (t.problem === "missing SKILL.md" ? t.name : `${t.name} (${t.problem})`))
            .join(", ");
        return `Undocumented tool(s) in ${this.tools_dir}/: ${names}.`;
    }
    toDict() {
        return {
            ok: this.ok,
            enabled: this.enabled,
            staged: this.staged,
            tools_dir: this.tools_dir,
            skills_dir: this.skills_dir,
            tools: this.tools.map((t) => ({
                ...t,
                ...(t.draft ? { draft: { ...t.draft } } : {}),
            })),
            promoted: this.promoted.map((p) => ({ ...p })),
            orphan_drafts: [...this.orphan_drafts],
        };
    }
}
// --------------------------------------------------------------------------- frontmatter
const DOUBLE_ESCAPES = {
    "\\": "\\",
    '"': '"',
    n: "\n",
    t: "\t",
    r: "\r",
};
function parseQuoted(value) {
    const quote = value[0];
    if (quote === '"') {
        const chars = [];
        let i = 1;
        const n = value.length;
        while (i < n) {
            const ch = value[i];
            if (ch === "\\" && i + 1 < n) {
                const nxt = value[i + 1];
                chars.push(DOUBLE_ESCAPES[nxt] ?? "\\" + nxt);
                i += 2;
                continue;
            }
            if (ch === '"') {
                const tail = value.slice(i + 1).trimStart();
                if (!tail || tail.startsWith("#")) {
                    return chars.join("");
                }
                return null;
            }
            chars.push(ch);
            i += 1;
        }
        return null;
    }
    if (quote === "'") {
        const chars = [];
        let i = 1;
        const n = value.length;
        while (i < n) {
            const ch = value[i];
            if (ch === "'") {
                if (i + 1 < n && value[i + 1] === "'") {
                    chars.push("'");
                    i += 2;
                    continue;
                }
                const tail = value.slice(i + 1).trimStart();
                if (!tail || tail.startsWith("#")) {
                    return chars.join("");
                }
                return null;
            }
            chars.push(ch);
            i += 1;
        }
        return null;
    }
    return null;
}
function unquote(raw) {
    let value = raw.trim();
    if (value.startsWith("'") || value.startsWith('"')) {
        const parsed = parseQuoted(value);
        if (parsed !== null) {
            return parsed;
        }
    }
    const commentIdx = value.indexOf(" #");
    if (commentIdx !== -1) {
        value = value.slice(0, commentIdx).trimEnd();
    }
    return value;
}
/**
 * Parse the leading `---` YAML frontmatter block (flat `key: value` subset).
 * Supports plain/quoted scalars (including multi-line plain scalars and trailing
 * comments) and `|` / `>` block scalars. Returns `null` if missing or unterminated.
 */
export function parseFrontmatter(input) {
    const text = input.startsWith("\ufeff") ? input.slice(1) : input;
    const lines = text.split(/\r?\n/);
    if (lines.length === 0 || lines[0].trim() !== "---") {
        return null;
    }
    let end = -1;
    for (let i = 1; i < lines.length; i++) {
        const t = lines[i].trim();
        if (t === "---" || t === "...") {
            end = i;
            break;
        }
    }
    if (end === -1) {
        return null;
    }
    const body = lines.slice(1, end);
    const out = {};
    let i = 0;
    while (i < body.length) {
        const line = body[i];
        i += 1;
        if (!line.trim() || line.trimStart().startsWith("#") || /^\s/.test(line)) {
            continue;
        }
        const colon = line.indexOf(":");
        if (colon === -1) {
            continue;
        }
        const key = line.slice(0, colon).trim();
        const rest = line.slice(colon + 1).trim();
        let value;
        if (rest.startsWith("|") || rest.startsWith(">")) {
            const folded = rest[0] === ">";
            const block = [];
            while (i < body.length && (!body[i].trim() || /^\s/.test(body[i]))) {
                block.push(body[i].trim());
                i += 1;
            }
            value = folded ? block.filter(Boolean).join(" ") : block.join("\n").trim();
        }
        else if (rest === "") {
            const block = [];
            while (i < body.length && /^\s/.test(body[i]) && body[i].trim()) {
                if (body[i].trimStart().startsWith("#")) {
                    break;
                }
                block.push(body[i].trim());
                i += 1;
            }
            value = block.join(" ");
        }
        else if ((rest.startsWith("'") || rest.startsWith('"')) && parseQuoted(rest) !== null) {
            value = unquote(rest);
        }
        else {
            const parts = [rest];
            while (i < body.length && /^\s/.test(body[i]) && body[i].trim()) {
                if (body[i].trimStart().startsWith("#")) {
                    break;
                }
                parts.push(body[i].trim());
                i += 1;
            }
            value = unquote(parts.join(" "));
        }
        out[key] = value.trim();
    }
    return out;
}
export function validateSkill(skillPath, expectedName) {
    let st;
    try {
        st = fs.statSync(skillPath);
    }
    catch {
        return { ok: false, problem: "missing SKILL.md", description: "" };
    }
    if (!st.isFile()) {
        return { ok: false, problem: "missing SKILL.md", description: "" };
    }
    let text;
    try {
        text = fs.readFileSync(skillPath, "utf8");
    }
    catch (err) {
        return {
            ok: false,
            problem: `invalid SKILL.md: unreadable (${err.name})`,
            description: "",
        };
    }
    const fm = parseFrontmatter(text);
    if (fm === null) {
        return { ok: false, problem: "invalid SKILL.md: missing --- frontmatter", description: "" };
    }
    const name = (fm.name ?? "").trim();
    const desc = (fm.description ?? "").trim();
    const missing = [];
    if (!name)
        missing.push("name");
    if (!desc)
        missing.push("description");
    if (missing.length > 0) {
        return { ok: false, problem: `invalid SKILL.md: missing ${missing.join(" + ")}`, description: desc };
    }
    if (name !== expectedName) {
        return {
            ok: false,
            problem: `invalid SKILL.md: name '${name}' != '${expectedName}'`,
            description: desc,
        };
    }
    return { ok: true, problem: "", description: desc };
}
// --------------------------------------------------------------------------- glob & discovery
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
                let stuff = pattern.slice(i, j).replace(/\\/g, "\\\\");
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
    return new RegExp(regex);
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
        if (e.name === "__main__.py" || isExecutable(st)) {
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
    const inside = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], {
        cwd: root,
        encoding: "utf8",
        timeout: 10_000,
    });
    if (inside.error || inside.status !== 0 || inside.stdout.trim() !== "true") {
        throw new SimError("staged tool check requires a git repository");
    }
    const diff = spawnSync("git", ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR", "--relative", "--", toolsDir], {
        cwd: root,
        encoding: "utf8",
        timeout: 10_000,
    });
    if (diff.error || diff.status !== 0) {
        const detail = diff.stderr?.trim() || diff.error?.message || "git diff --cached failed";
        throw new SimError(`failed to inspect staged files: ${detail}`);
    }
    const prefix = toolsDir.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
    const entries = new Set();
    for (const rawPath of diff.stdout.split("\0")) {
        if (!rawPath)
            continue;
        const norm = rawPath.replace(/\\/g, "/");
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
function normalizeDraftStem(raw) {
    const trimmed = raw.trim().replace(/\.md$/i, "");
    if (!trimmed || trimmed.startsWith(".") || trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("..")) {
        throw new SimError(`invalid skill draft name ${JSON.stringify(raw)}`);
    }
    return trimmed;
}
export function dismissSkillDraft(root, rawStem) {
    const stem = normalizeDraftStem(rawStem);
    const rel = `${SKILL_DRAFTS_DIR}/${stem}.md`;
    const abs = path.join(root, rel);
    let isFile = false;
    try {
        isFile = fs.statSync(abs).isFile();
    }
    catch {
        isFile = false;
    }
    if (!isFile) {
        throw new SimError(`no skill draft found at ${rel}`);
    }
    fs.unlinkSync(abs);
    try {
        fs.rmdirSync(path.join(root, SKILL_DRAFTS_DIR));
    }
    catch {
        // Leave directory if other drafts remain.
    }
    return rel;
}
function listDraftFiles(root) {
    const draftsAbsDir = path.join(root, SKILL_DRAFTS_DIR);
    const out = new Map();
    let entries;
    try {
        if (!fs.statSync(draftsAbsDir).isDirectory()) {
            return out;
        }
        entries = fs.readdirSync(draftsAbsDir, { withFileTypes: true });
    }
    catch {
        return out;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
        if (e.name.startsWith(".") || !e.name.endsWith(".md")) {
            continue;
        }
        const stem = e.name.slice(0, -3);
        if (!stem) {
            continue;
        }
        const full = path.join(draftsAbsDir, e.name);
        try {
            if (!fs.statSync(full).isFile()) {
                continue;
            }
        }
        catch {
            continue;
        }
        out.set(stem, `${SKILL_DRAFTS_DIR}/${e.name}`);
    }
    return out;
}
function validateDraft(draftAbsPath, expectedName) {
    const res = validateSkill(draftAbsPath, expectedName);
    return {
        ok: res.ok,
        problem: res.problem.replace(/^invalid SKILL\.md:/, "invalid draft:"),
    };
}
export function checkTools(root, cfg, options = {}) {
    const config = cfg ?? loadConfig(root);
    const toolsDir = config.tools_dir || "";
    const skillsDir = config.skills_dir || ".agents/skills";
    const staged = Boolean(options.staged);
    const promote = Boolean(options.promote);
    if (staged && promote) {
        throw new SimError("cannot combine 'promote' with 'staged'");
    }
    const report = new ToolReport({
        enabled: Boolean(toolsDir),
        staged,
        tools_dir: toolsDir,
        skills_dir: skillsDir,
    });
    if (!toolsDir) {
        return report;
    }
    const onlyEntries = staged ? getStagedToolEntries(root, toolsDir) : undefined;
    const discovered = discoverTools(root, config, onlyEntries);
    if (promote) {
        const drafts = listDraftFiles(root);
        const targetSkill = options.skill !== undefined && options.skill.trim() ? normalizeDraftStem(options.skill) : null;
        if (targetSkill !== null) {
            const draftRel = drafts.get(targetSkill);
            if (!draftRel) {
                throw new SimError(`no skill draft found at ${SKILL_DRAFTS_DIR}/${targetSkill}.md`);
            }
            if (!discovered.some((d) => d.name === targetSkill)) {
                throw new SimError(`orphan skill draft ${draftRel} has no matching tool in ${toolsDir}/`);
            }
            const draftAbs = path.join(root, draftRel);
            const check = validateDraft(draftAbs, targetSkill);
            if (!check.ok) {
                throw new SimError(`${draftRel}: ${check.problem}`);
            }
            const skillRel = `${skillsDir}/${targetSkill}/${SKILL_FILE}`;
            const content = fs.readFileSync(draftAbs, "utf8");
            atomicWrite(path.join(root, skillRel), content);
            fs.unlinkSync(draftAbs);
            report.promoted.push({ name: targetSkill, from: draftRel, to: skillRel });
        }
        else {
            const seen = new Set();
            for (const { name } of discovered) {
                if (seen.has(name))
                    continue;
                seen.add(name);
                const draftRel = drafts.get(name);
                if (!draftRel)
                    continue;
                const draftAbs = path.join(root, draftRel);
                const check = validateDraft(draftAbs, name);
                if (!check.ok) {
                    continue;
                }
                const skillRel = `${skillsDir}/${name}/${SKILL_FILE}`;
                const content = fs.readFileSync(draftAbs, "utf8");
                atomicWrite(path.join(root, skillRel), content);
                fs.unlinkSync(draftAbs);
                report.promoted.push({ name, from: draftRel, to: skillRel });
            }
        }
        if (report.promoted.length > 0) {
            try {
                fs.rmdirSync(path.join(root, SKILL_DRAFTS_DIR));
            }
            catch {
                // Leave directory if non-empty (e.g. invalid or orphan drafts remain).
            }
        }
    }
    const remainingDrafts = listDraftFiles(root);
    const discoveredNames = new Set();
    for (const { name, relPath } of discovered) {
        discoveredNames.add(name);
        const skillRel = `${skillsDir}/${name}/${SKILL_FILE}`;
        const res = validateSkill(path.join(root, skillRel), name);
        const draftRel = remainingDrafts.get(name);
        let draft;
        if (draftRel) {
            const dRes = validateDraft(path.join(root, draftRel), name);
            draft = { path: draftRel, ok: dRes.ok, problem: dRes.problem };
        }
        report.tools.push({
            name,
            path: relPath,
            skill_path: skillRel,
            ok: res.ok,
            problem: res.problem,
            description: res.description,
            ...(draft ? { draft } : {}),
        });
    }
    if (!staged) {
        for (const [stem, draftRel] of remainingDrafts) {
            if (!discoveredNames.has(stem)) {
                report.orphan_drafts.push(draftRel);
            }
        }
    }
    return report;
}
export function formatToolReport(report) {
    if (!report.enabled) {
        return "Tool gate disabled (tools_dir is empty).";
    }
    const lines = [];
    for (const p of report.promoted) {
        lines.push(`Promoted ${p.from} -> ${p.to}`);
    }
    if (report.tools.length === 0) {
        lines.push(`OK: no ${report.staged ? "staged " : ""}tools in ${report.tools_dir}/.`);
        if (report.orphan_drafts.length > 0) {
            lines.push(`Orphan draft(s): ${report.orphan_drafts.join(", ")}`);
        }
        return lines.join("\n");
    }
    for (const t of report.tools) {
        if (!t.ok) {
            let detail = t.problem === "missing SKILL.md" ? `missing ${t.skill_path}` : `${t.problem} (${t.skill_path})`;
            if (t.draft) {
                detail += t.draft.ok
                    ? ` (draft ready: ${t.draft.path})`
                    : ` (draft invalid: ${t.draft.path} — ${t.draft.problem})`;
            }
            lines.push(`[FAIL] ${t.path}: ${detail}`);
        }
        else if (t.draft) {
            const status = t.draft.ok ? `pending draft ${t.draft.path}` : `invalid draft ${t.draft.path} — ${t.draft.problem}`;
            lines.push(`[ok  ] ${t.path}: ${status}`);
        }
    }
    if (report.orphan_drafts.length > 0) {
        lines.push(`Orphan draft(s): ${report.orphan_drafts.join(", ")}`);
    }
    if (report.ok) {
        const scope = report.staged ? "staged tool(s)" : "tool(s)";
        lines.push(`OK: ${report.tools.length} ${scope} documented in ${report.tools_dir}/.`);
    }
    else {
        const readyCount = report.failing.filter((t) => t.draft?.ok).length;
        if (readyCount === report.failing.length) {
            lines.push("Promote ready drafts with `promote` (`sim promote --skills`).");
        }
        else if (readyCount > 0) {
            lines.push("Promote ready drafts with `promote` (`sim promote --skills`), or add missing SKILL.md files.");
        }
        else {
            lines.push(`Add missing ${report.skills_dir}/<stem>/SKILL.md (or draft in ${SKILL_DRAFTS_DIR}/<stem>.md and run \`promote\`).`);
        }
    }
    return lines.join("\n");
}
