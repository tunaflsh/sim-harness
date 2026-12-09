import * as fs from "node:fs";
import * as path from "node:path";
import { loadConfig, SIM_DIR } from "../config.js";
import { SimError } from "../core/errors.js";
import { atomicWrite, isExistingFile } from "../core/fs.js";
import { discoverTools, getStagedToolEntries } from "./discovery.js";
import { validateSkill } from "./frontmatter.js";
import { ToolReport, } from "./types.js";
export const SKILL_FILE = "SKILL.md";
export const SKILL_DRAFTS_DIR = `${SIM_DIR}/skill-drafts`;
export function normalizeDraftStem(raw) {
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
    if (!isExistingFile(abs)) {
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
export function listDraftFiles(root) {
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
        if (!isExistingFile(path.join(draftsAbsDir, e.name))) {
            continue;
        }
        out.set(stem, `${SKILL_DRAFTS_DIR}/${e.name}`);
    }
    return out;
}
export function validateDraft(draftAbsPath, expectedName) {
    const res = validateSkill(draftAbsPath, expectedName);
    return {
        ok: res.ok,
        problem: res.problem.replace(/^invalid SKILL\.md:/, "invalid draft:"),
    };
}
export function promoteDraftFile(root, skillsDir, stem, draftRel, options) {
    const draftAbs = path.join(root, draftRel);
    const check = validateDraft(draftAbs, stem);
    if (!check.ok) {
        if (options?.skipInvalid) {
            return null;
        }
        throw new SimError(`${draftRel}: ${check.problem}`);
    }
    const skillRel = `${skillsDir}/${stem}/${SKILL_FILE}`;
    const content = fs.readFileSync(draftAbs, "utf8");
    atomicWrite(path.join(root, skillRel), content);
    fs.unlinkSync(draftAbs);
    return { name: stem, from: draftRel, to: skillRel };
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
            report.promoted.push(promoteDraftFile(root, skillsDir, targetSkill, draftRel));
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
                const promoted = promoteDraftFile(root, skillsDir, name, draftRel, { skipInvalid: true });
                if (promoted) {
                    report.promoted.push(promoted);
                }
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
        return "Tool gate disabled: tools_dir is empty.";
    }
    const lines = [];
    for (const p of report.promoted) {
        lines.push(`Promoted ${p.from} -> ${p.to}`);
    }
    const orphanLabel = report.orphan_drafts.length === 1 ? "Orphan draft" : "Orphan drafts";
    if (report.tools.length === 0) {
        lines.push(`OK: no ${report.staged ? "staged " : ""}tools in ${report.tools_dir}/.`);
        if (report.orphan_drafts.length > 0) {
            lines.push(`${orphanLabel}: ${report.orphan_drafts.join(", ")}`);
        }
        return lines.join("\n");
    }
    for (const t of report.tools) {
        if (!t.ok) {
            let detail = t.problem === "missing SKILL.md" ? `missing ${t.skill_path}` : `${t.problem} in ${t.skill_path}`;
            if (t.draft) {
                detail += t.draft.ok
                    ? ` — draft ready: ${t.draft.path}`
                    : ` — draft invalid: ${t.draft.path}: ${t.draft.problem}`;
            }
            lines.push(`[FAIL] ${t.path}: ${detail}`);
        }
        else if (t.draft) {
            const status = t.draft.ok ? `pending draft ${t.draft.path}` : `invalid draft ${t.draft.path} — ${t.draft.problem}`;
            lines.push(`[ok  ] ${t.path}: ${status}`);
        }
    }
    if (report.orphan_drafts.length > 0) {
        lines.push(`${orphanLabel}: ${report.orphan_drafts.join(", ")}`);
    }
    if (report.ok) {
        const noun = report.tools.length === 1 ? "tool" : "tools";
        const scope = report.staged ? `staged ${noun}` : noun;
        lines.push(`OK: ${report.tools.length} ${scope} documented in ${report.tools_dir}/.`);
    }
    else {
        const readyCount = report.failing.filter((t) => t.draft?.ok).length;
        if (readyCount === report.failing.length) {
            lines.push("Promote ready drafts via `promote` with `skills: true` or `sim promote --skills`.");
        }
        else if (readyCount > 0) {
            lines.push("Promote ready drafts via `promote` with `skills: true` or `sim promote --skills`, or add missing SKILL.md files.");
        }
        else {
            lines.push(`Add missing ${report.skills_dir}/<stem>/SKILL.md, or draft it in ${SKILL_DRAFTS_DIR}/<stem>.md and run \`promote\`.`);
        }
    }
    return lines.join("\n");
}
