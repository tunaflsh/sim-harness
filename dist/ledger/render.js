import {} from "../config.js";
import { SimError } from "../core/errors.js";
import { brief, cleanList, isStrictInt, oneLine } from "../core/utils.js";
import { idNum } from "./store.js";
import { BRIEFING_FIELD_LIMIT, isVerdict, VERDICT_MARK, } from "./types.js";
export const BRIEFING_TITLE = "## SIM Instructions (managed by sim-harness — do not hand-edit)";
export const SUMMARY_TITLE = "## SIM Memory Briefing";
export const EXPANDED_HEADING = "### Recorded Problems";
export const INDEX_HEADING = "### Recorded Problems (index)";
export const PULL_RULE = "1. Call `summary` (`sim summary`) at task start and after compaction.";
export const SUMMARY_RULES = [
    "How to use these entries:",
    "1. Treat entries as prior experience, not rigid rules.",
    "2. Check an entry's context via `find` (`id`) for files, evidence, harness, and model before relying on or overriding it.",
    "3. Start from an existing problem when it explains the current failure; open a new problem only when existing entries do not.",
    "4. Revisit a `falsified` attempt only when new evidence or changed code or context justifies it.",
    "5. Revise, replace, or override a `fixed` change when new evidence warrants it, and record the new outcome.",
    "6. Weight entries more heavily when code and conditions still match, and less after major refactors or environment changes.",
    "7. Consolidate entries via `consolidate` only when they share a verified root cause or an entry's framing has drifted—not into broad categories; archive standalone entries via `archive` only when obsolete or no longer applicable, not merely because they are `fixed`.",
];
export function verdictCounts(problem) {
    const counts = {
        falsified: 0,
        partial: 0,
        fixed: 0,
        regressed: 0,
    };
    for (const a of problem.attempts) {
        if (isVerdict(a.verdict)) {
            counts[a.verdict] += 1;
        }
    }
    const order = ["falsified", "partial", "regressed", "fixed"];
    const parts = order.filter((v) => counts[v] > 0).map((v) => `${counts[v]} ${v}`);
    return parts.length > 0 ? parts.join(", ") : "0 attempts";
}
export function headerBracket(problem) {
    const parts = [];
    if (problem.archived) {
        parts.push(problem.superseded_by ? `archived -> ${problem.superseded_by}` : "archived");
    }
    if (problem.tags.length > 0) {
        parts.push(problem.tags.map((t) => brief(t, 40)).join(", "));
    }
    parts.push(verdictCounts(problem));
    return parts.join(" | ");
}
function supersedesSuffix(problem) {
    if (!problem.supersedes || problem.supersedes.length === 0)
        return "";
    return ` (supersedes ${problem.supersedes.join(", ")})`;
}
function evidenceSuffix(a) {
    const ev = a.evidence ?? [];
    if (ev.length === 0)
        return "";
    return " [" + ev.map((e) => `\`${brief(e, 120)}\``).join(", ") + "]";
}
export function renderExpanded(problem) {
    const lines = [
        `- **${problem.id}** [${headerBracket(problem)}]: ${brief(problem.name, BRIEFING_FIELD_LIMIT)}${supersedesSuffix(problem)}`,
    ];
    for (const a of problem.attempts) {
        const verdict = a.verdict ?? "?";
        const mark = isVerdict(verdict) ? VERDICT_MARK[verdict] : "?";
        const flags = a.reverted ? " (reverted)" : "";
        lines.push(`  - A${a.attempt ?? "?"} ${mark} ${verdict}${flags}: ` +
            `${brief(a.what, BRIEFING_FIELD_LIMIT)} | observed: ${brief(a.observed, BRIEFING_FIELD_LIMIT)}${evidenceSuffix(a)}`);
    }
    return lines;
}
export function renderIndex(problem) {
    return `- **${problem.id}** [${headerBracket(problem)}]: ${brief(problem.name, BRIEFING_FIELD_LIMIT)}${supersedesSuffix(problem)} -> \`sim find --id ${problem.id}\``;
}
function formatQueueRule(cfg, fallback) {
    const custom = oneLine(cfg.queue_rule ?? "")
        .replace(/^2\.\s+/, "")
        .replace(/<!--/g, "&lt;!--")
        .replace(/-->/g, "--&gt;");
    return `2. ${custom || fallback}`;
}
function buildPointerRules(cfg) {
    if (cfg.tools_dir) {
        const td = brief(cfg.tools_dir, 200);
        const sd = brief(cfg.skills_dir || ".agents/skills", 200);
        return [
            PULL_RULE,
            formatQueueRule(cfg, "Queue substantive tested or awaiting-feedback attempts via `queue` (`sim queue`), and draft new or updated tool skills in `.sim/skill-drafts/<stem>.md` (matching the script filename stem or tool dir name, with `name` and `description` frontmatter)."),
            `3. Check available skills and \`${td}/\` before writing a helper script.`,
            `4. Workers do not edit \`${sd}/\` or run \`promote\`, \`archive\`, or \`consolidate\`; the coordinator (or solo agent) reviews pending entries via \`summary\` (\`include_queue: true\`), accepts or dismisses queued entries via \`promote\` (\`sim promote\`), and promotes finalized skill drafts before committing tool scripts.`,
        ];
    }
    return [
        PULL_RULE,
        formatQueueRule(cfg, "Queue substantive tested or awaiting-feedback attempts via `queue` (`sim queue`)."),
        "3. Workers do not run `promote`, `archive`, or `consolidate`; the coordinator (or solo agent) reviews pending entries via `summary` (`include_queue: true`) and accepts or dismisses queued entries via `promote` (`sim promote`).",
    ];
}
export function renderStaticPointer(cfg) {
    return [BRIEFING_TITLE, "", ...buildPointerRules(cfg)].join("\n") + "\n";
}
function negTs(ts) {
    if (!ts)
        return 0;
    const ms = Date.parse(ts);
    return Number.isNaN(ms) ? 0 : -ms;
}
/**
 * Agent-first pulled briefing of non-archived evaluated problems.
 * Optional `tags` filters to problems carrying all requested tags (case-insensitive).
 * Sorted deterministically by `updated_at` descending, then `idNum` descending.
 * Renders all visible problems in full if within `budget`; otherwise renders all
 * visible problems as 1-line index entries with a brief note.
 */
export function renderSummary(ledger, cfg, options = {}) {
    if (options.budget !== undefined && (!isStrictInt(options.budget) || options.budget <= 0)) {
        throw new SimError("summary budget must be a positive integer");
    }
    const budget = options.budget ?? cfg.summary_budget_chars ?? 16000;
    const requestedTags = cleanList(options.tags);
    const wantTags = new Set(requestedTags.map((t) => t.toLowerCase()));
    const visible = ledger.problems.filter((p) => {
        if (p.archived)
            return false;
        if (wantTags.size > 0) {
            const pTags = new Set(p.tags.map((t) => t.toLowerCase()));
            for (const wt of wantTags) {
                if (!pTags.has(wt))
                    return false;
            }
        }
        return true;
    });
    visible.sort((a, b) => {
        const ta = negTs(a.updated_at);
        const tb = negTs(b.updated_at);
        if (ta !== tb)
            return ta - tb;
        return idNum(b.id) - idNum(a.id);
    });
    const header = [SUMMARY_TITLE, "", ...SUMMARY_RULES, ""];
    const pendingSuffix = options.pendingLines && options.pendingLines.length > 0 ? ["", ...options.pendingLines] : [];
    const fullLines = [...header, EXPANDED_HEADING];
    if (visible.length > 0) {
        for (const p of visible) {
            fullLines.push(...renderExpanded(p));
        }
    }
    else if (requestedTags.length > 0) {
        const tagList = requestedTags.map((t) => brief(t, 40)).join(", ");
        fullLines.push(`- (no non-archived problems match tags: ${tagList})`);
    }
    else {
        fullLines.push("- (none yet — queue tested attempts with `queue` / `sim queue` and accept via `promote` / `sim promote`)");
    }
    const full = [...fullLines, ...pendingSuffix].join("\n") + "\n";
    if (visible.length === 0 || full.length <= budget) {
        return full;
    }
    const indexLines = [
        ...header,
        INDEX_HEADING,
        `Note: full output (${full.length} chars) exceeded budget (${budget} chars); showing all ${visible.length} problem(s) as 1-line index entries. Inspect entries with \`find\` (\`sim find --id P1,P2\`), or filter with \`tags\` / \`query\`.`,
        ...visible.map((p) => renderIndex(p)),
        ...pendingSuffix,
    ];
    return indexLines.join("\n") + "\n";
}
export function renderShow(_ledger, problem) {
    const arch = problem.archived
        ? problem.superseded_by
            ? ` [archived -> ${problem.superseded_by}]`
            : " [archived]"
        : "";
    const lines = [`${problem.id}${arch} ${problem.name}`];
    if (problem.supersedes && problem.supersedes.length > 0) {
        lines.push(`supersedes: ${problem.supersedes.join(", ")}`);
    }
    if (problem.superseded_by) {
        lines.push(`superseded by: ${problem.superseded_by}`);
    }
    if (problem.aka && problem.aka.length > 0) {
        lines.push(`also known as: ${problem.aka.join("; ")}`);
    }
    if (problem.tags.length > 0) {
        lines.push(`tags: ${problem.tags.join(", ")}`);
    }
    lines.push(`opened: ${problem.opened_at || ""}  updated: ${problem.updated_at || ""}`);
    lines.push(`verdicts: ${verdictCounts(problem)}`);
    lines.push("attempts:");
    for (const a of problem.attempts) {
        const provParts = [];
        if (a.harness)
            provParts.push(`harness=${a.harness}`);
        if (a.model)
            provParts.push(`model=${a.model}`);
        const prov = provParts.length > 0 ? " " + provParts.join(" ") : "";
        const flags = a.reverted ? " (reverted)" : "";
        const origin = a.origin ? ` (from ${a.origin})` : "";
        lines.push(`  #${a.attempt} ${a.verdict}${flags}${origin} — ${a.timestamp || ""}${prov}`.trimEnd());
        lines.push(`     what: ${a.what ?? ""}`);
        if (a.predicted) {
            lines.push(`     predicted: ${a.predicted}`);
        }
        lines.push(`     observed: ${a.observed ?? ""}`);
        if (a.files && a.files.length > 0) {
            lines.push(`     files: ${a.files.join(", ")}`);
        }
        if (a.evidence && a.evidence.length > 0) {
            lines.push(`     evidence: ${a.evidence.join(", ")}`);
        }
    }
    return lines.join("\n") + "\n";
}
export function renderFind(results) {
    if (results.length === 0) {
        return "No matching problems.\n";
    }
    const lines = [];
    for (const { problem: p, attempts } of results) {
        lines.push(`${p.id} [${headerBracket(p)}]: ${p.name}`);
        for (const a of attempts) {
            lines.push(`  #${a.attempt} ${a.verdict}: ${oneLine(a.what)}`);
        }
    }
    return lines.join("\n") + "\n";
}
