import * as fs from "node:fs";
import { isExistingFile } from "../core/fs.js";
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
 * Split and parse a leading `---` YAML frontmatter block (flat `key: value` subset)
 * alongside the remaining Markdown body and closing delimiter line index.
 * Returns `null` if missing or unterminated.
 */
export function splitFrontmatter(input) {
    const text = input.startsWith("\ufeff") ? input.slice(1) : input;
    const lines = text.split(/\r?\n/);
    if (lines.length === 0 || lines[0].trim() !== "---") {
        return null;
    }
    let end = -1;
    for (let i = 1; i < lines.length; i++) {
        if (/^\s/.test(lines[i])) {
            continue;
        }
        const t = lines[i].trimEnd();
        if (t === "---" || t === "...") {
            end = i;
            break;
        }
    }
    if (end === -1) {
        return null;
    }
    const fmLines = lines.slice(1, end);
    const frontmatter = {};
    let i = 0;
    while (i < fmLines.length) {
        const line = fmLines[i];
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
            while (i < fmLines.length && (!fmLines[i].trim() || /^\s/.test(fmLines[i]))) {
                block.push(fmLines[i].trim());
                i += 1;
            }
            value = folded ? block.filter(Boolean).join(" ") : block.join("\n").trim();
        }
        else if (rest === "") {
            const block = [];
            while (i < fmLines.length && /^\s/.test(fmLines[i]) && fmLines[i].trim()) {
                if (fmLines[i].trimStart().startsWith("#")) {
                    break;
                }
                block.push(fmLines[i].trim());
                i += 1;
            }
            value = block.join(" ");
        }
        else if ((rest.startsWith("'") || rest.startsWith('"')) && parseQuoted(rest) !== null) {
            value = unquote(rest);
        }
        else {
            const parts = [rest];
            while (i < fmLines.length && /^\s/.test(fmLines[i]) && fmLines[i].trim()) {
                if (fmLines[i].trimStart().startsWith("#")) {
                    break;
                }
                parts.push(fmLines[i].trim());
                i += 1;
            }
            value = unquote(parts.join(" "));
        }
        frontmatter[key] = value.trim();
    }
    return {
        frontmatter,
        body: lines.slice(end + 1).join("\n"),
        endLine: end,
    };
}
/**
 * Parse the leading `---` YAML frontmatter block (flat `key: value` subset).
 * Supports plain/quoted scalars (including multi-line plain scalars and trailing
 * comments) and `|` / `>` block scalars. Returns `null` if missing or unterminated.
 */
export function parseFrontmatter(input) {
    return splitFrontmatter(input)?.frontmatter ?? null;
}
export function validateSkill(skillPath, expectedName) {
    if (!isExistingFile(skillPath)) {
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
