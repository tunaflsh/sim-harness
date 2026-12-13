import { type SimConfig } from "../config.js";
import { SimError } from "../core/errors.js";
import { FIND_COMMIT_FILES_LIMIT, type CommitMetadata } from "../core/git.js";
import { brief, cleanList, isStrictInt, oneLine } from "../core/utils.js";
import { idNum } from "./store.js";
import {
  BRIEFING_FIELD_LIMIT,
  isVerdict,
  VERDICT_MARK,
  type Attempt,
  type FindMatch,
  type Ledger,
  type Problem,
  type SummaryOptions,
  type Verdict,
} from "./types.js";

export const BRIEFING_TITLE = "## SIM Instructions";
export const CLI_FALLBACK_LINE = "Use SIM tools, or the `sim` CLI if MCP is unavailable:";
export const SUMMARY_TITLE = "## SIM Memory Briefing";
export const EXPANDED_HEADING = "### Recorded Problems";
export const INDEX_HEADING = "### Problem Index";

export const PULL_RULE = "1. Call `summary` at task start and after compaction.";
export const DEFAULT_QUEUE_RULE =
  "Record problems with non-obvious root causes and recurring regressions via `record`. Skip routine fixes, features, and refactors.";

export function defaultToolRule(toolsDir = "", skillsDir = ".agents/skills"): string {
  const scope = toolsDir ? `existing skills and \`${brief(toolsDir, 200)}/\`` : "existing skills";
  const sd = brief(skillsDir || ".agents/skills", 200);
  return (
    `Check ${scope} before adding tooling; match the repo's runtime model such as in-process commands, live client APIs, helper mods, or scripts. ` +
    `When adding or changing tools or runtime capabilities, update their skill docs: solo agents and top-level coordinators edit \`${sd}/<name>/SKILL.md\` directly with valid \`name\` and \`description\` frontmatter; subagents, workers, and internal coordinators draft in \`.sim/skill-drafts/<name>.md\`.`
  );
}

export const DEFAULT_TOOL_RULE = defaultToolRule("");

export const SUMMARY_RULES = [
  "How to use these entries:",
  "1. Treat entries as prior experience, not rigid rules.",
  "2. Expanded entries already show each attempt's `what`, `observed`, inline commit SHAs like `[@abc1234]`, and `evidence`. Jump straight to `git show <sha>` when an inline SHA is shown, or call `find` by ID for relevant entries to inspect `files`, `predicted`, and live commit metadata with changed files, and verify prior claims still hold after major refactors or environment changes.",
  "3. Reuse an existing problem by passing `id: \"P#\"` to `record` whenever it explains the current failure; open a new problem via `name` only when no existing entry applies to avoid duplicates.",
  "4. Revisit a `falsified` approach only when new evidence, code changes, or context justify it.",
  "5. Revise, replace, or override a `fixed` solution when new evidence warrants it, and record the new outcome against the same `P#`.",
  "6. Use `consolidate` only for a verified shared root cause or drifted framing, not broad categories; use `archive` only when a problem is obsolete, not merely because it is `fixed`.",
  "7. Recording modes on `record`: commit code fixes first unless using `backfill: true`, and pass `commits` on backfills; normal non-reverted promotes auto-record landed commit SHAs. Solo agents and top-level coordinators use 1-step `record` with `promote: true`, `id: \"P#\"` or `name`, `what`, `observed`, and `verdict`—this writes and auto-commits `.sim/ledger.json` in tracked mode so do not run a follow-up `summary` or manual ledger commit. Subagents, workers, and internal coordinators call `record` without `promote` to stage `Q#` safely, letting the top-level coordinator review via `summary` with `include_queue: true` and finalize `Q#` with `record` (`promote: true` or `dismiss: true`).",
];

export function verdictCounts(problem: Problem): string {
  const counts: Record<Verdict, number> = {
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
  const order: Verdict[] = ["falsified", "partial", "regressed", "fixed"];
  const parts = order.filter((v) => counts[v] > 0).map((v) => `${counts[v]} ${v}`);
  return parts.length > 0 ? parts.join(", ") : "0 attempts";
}

export function headerBracket(problem: Problem): string {
  const parts: string[] = [];
  if (problem.archived) {
    parts.push(problem.superseded_by ? `archived -> ${problem.superseded_by}` : "archived");
  }
  if (problem.tags.length > 0) {
    parts.push(problem.tags.map((t) => brief(t, 40)).join(", "));
  }
  parts.push(verdictCounts(problem));
  return parts.join(" | ");
}

function supersedesSuffix(problem: Problem): string {
  if (!problem.supersedes || problem.supersedes.length === 0) return "";
  return ` (supersedes ${problem.supersedes.join(", ")})`;
}

const MAX_SUMMARY_COMMITS = 3;

function commitsSuffix(a: Attempt): string {
  const commits = a.commits ?? [];
  if (commits.length === 0) return "";
  const shown = commits.slice(0, MAX_SUMMARY_COMMITS).map((c) => `@${brief(c.slice(0, 7), 16)}`);
  if (commits.length > MAX_SUMMARY_COMMITS) {
    shown.push(`+${commits.length - MAX_SUMMARY_COMMITS} more`);
  }
  return ` [${shown.join(", ")}]`;
}

function evidenceSuffix(a: Attempt): string {
  const ev = a.evidence ?? [];
  if (ev.length === 0) return "";
  return " [" + ev.map((e) => `\`${brief(e, 120)}\``).join(", ") + "]";
}

export function renderExpanded(problem: Problem): string[] {
  const lines = [
    `- **${problem.id}** [${headerBracket(problem)}]: ${brief(problem.name, BRIEFING_FIELD_LIMIT)}${supersedesSuffix(problem)}`,
  ];

  for (const a of problem.attempts) {
    const verdict = a.verdict ?? "?";
    const mark = isVerdict(verdict) ? VERDICT_MARK[verdict] : "?";
    const flags = a.reverted ? " (reverted)" : "";
    lines.push(
      `  - A${a.attempt ?? "?"} ${mark} ${verdict}${flags}: ` +
        `${brief(a.what, BRIEFING_FIELD_LIMIT)} | observed: ${brief(a.observed, BRIEFING_FIELD_LIMIT)}${commitsSuffix(a)}${evidenceSuffix(a)}`,
    );
  }

  return lines;
}

export function renderIndex(problem: Problem): string {
  return `- **${problem.id}** [${headerBracket(problem)}]: ${brief(problem.name, BRIEFING_FIELD_LIMIT)}${supersedesSuffix(problem)} -> \`sim find --id ${problem.id}\``;
}

function formatQueueRule(cfg: SimConfig): string {
  const custom = oneLine(cfg.queue_rule ?? "")
    .replace(/^2\.\s+/, "")
    .replace(/<!--/g, "&lt;!--")
    .replace(/-->/g, "--&gt;");
  return `2. ${custom || DEFAULT_QUEUE_RULE}`;
}

function formatToolRule(cfg: SimConfig): string {
  const custom = oneLine(cfg.tool_rule ?? "")
    .replace(/^3\.\s+/, "")
    .replace(/<!--/g, "&lt;!--")
    .replace(/-->/g, "--&gt;");
  return `3. ${custom || defaultToolRule(cfg.tools_dir, cfg.skills_dir)}`;
}

function buildPointerRules(cfg: SimConfig): string[] {
  const sd = brief(cfg.skills_dir || ".agents/skills", 200);
  return [
    PULL_RULE,
    formatQueueRule(cfg),
    formatToolRule(cfg),
    `4. Role boundaries: Subagents, workers, and internal coordinators must never edit \`${sd}/\`, pass \`promote: true\` or \`dismiss: true\` on \`record\` or \`check_tools\`, or run \`archive\` or \`consolidate\`; stage attempts via \`record\` without \`promote\` and draft skills in \`.sim/skill-drafts/<name>.md\`. Solo agents and top-level coordinators commit code first unless \`backfill: true\`, call \`record\` once with \`promote: true\`, \`id: "P#"\` or \`name\`, \`what\`, \`observed\`, and \`verdict\` to auto-commit \`.sim/ledger.json\` in tracked mode with no extra \`summary\` or manual ledger commit, review worker queues via \`summary\` with \`include_queue: true\`, and accept or dismiss worker skill drafts via \`check_tools\` with \`promote: true\` or \`dismiss: true\`.`,
  ];
}

export function renderStaticPointer(cfg: SimConfig): string {
  return [BRIEFING_TITLE, "", CLI_FALLBACK_LINE, ...buildPointerRules(cfg)].join("\n") + "\n";
}

function negTs(ts: string): number {
  if (!ts) return 0;
  const ms = Date.parse(ts);
  return Number.isNaN(ms) ? 0 : -ms;
}

export interface RenderedSummary {
  text: string;
  mode: "expanded" | "index" | "empty";
  chars: number;
  budget: number;
  shownIds: string[];
}

/**
 * Agent-first pulled briefing of non-archived evaluated problems with render metadata.
 * Optional `tags` filters to problems carrying all requested tags (case-insensitive).
 * Sorted deterministically by `updated_at` descending, then `idNum` descending.
 * Renders all visible problems in full if within `budget`; otherwise renders all
 * visible problems as 1-line index entries with a brief note.
 */
export function renderSummaryDetailed(
  ledger: Ledger,
  cfg: SimConfig,
  options: SummaryOptions = {},
): RenderedSummary {
  if (options.budget !== undefined && (!isStrictInt(options.budget) || options.budget <= 0)) {
    throw new SimError("summary budget must be a positive integer");
  }

  const budget = options.budget ?? cfg.summary_budget_chars ?? 16000;
  const requestedTags = cleanList(options.tags);
  const wantTags = new Set(requestedTags.map((t) => t.toLowerCase()));

  const visible = ledger.problems.filter((p) => {
    if (p.archived) return false;
    if (wantTags.size > 0) {
      const pTags = new Set(p.tags.map((t) => t.toLowerCase()));
      for (const wt of wantTags) {
        if (!pTags.has(wt)) return false;
      }
    }
    return true;
  });
  visible.sort((a, b) => {
    const ta = negTs(a.updated_at);
    const tb = negTs(b.updated_at);
    if (ta !== tb) return ta - tb;
    return idNum(b.id) - idNum(a.id);
  });

  const shownIds = visible.map((p) => p.id);
  const header = [SUMMARY_TITLE, "", ...SUMMARY_RULES, ""];

  const pendingSuffix =
    options.pendingLines && options.pendingLines.length > 0 ? ["", ...options.pendingLines] : [];

  const fullLines = [...header, EXPANDED_HEADING];
  if (visible.length > 0) {
    for (const p of visible) {
      fullLines.push(...renderExpanded(p));
    }
  } else if (requestedTags.length > 0) {
    const tagList = requestedTags.map((t) => brief(t, 40)).join(", ");
    fullLines.push(`- No active problems match tags: ${tagList}.`);
  } else {
    fullLines.push("- None yet. Record tested fixes or findings via `record` with `promote: true` for solo/coordinators, or without `promote` as a worker.");
  }
  const full = [...fullLines, ...pendingSuffix].join("\n") + "\n";

  if (visible.length === 0) {
    return { text: full, mode: "empty", chars: full.length, budget, shownIds };
  }
  if (full.length <= budget) {
    return { text: full, mode: "expanded", chars: full.length, budget, shownIds };
  }

  const problemWord = visible.length === 1 ? "problem" : "problems";
  const indexLines = [
    ...header,
    INDEX_HEADING,
    `Note: full output is ${full.length} chars, over the ${budget}-char budget; showing all ${visible.length} ${problemWord} as a 1-line index. Inspect entries with \`find\` by ID, or filter with \`tags\` or \`query\`.`,
    ...visible.map((p) => renderIndex(p)),
    ...pendingSuffix,
  ];
  const indexText = indexLines.join("\n") + "\n";
  return { text: indexText, mode: "index", chars: indexText.length, budget, shownIds };
}

/**
 * Agent-first pulled briefing of non-archived evaluated problems.
 */
export function renderSummary(
  ledger: Ledger,
  cfg: SimConfig,
  options: SummaryOptions = {},
): string {
  return renderSummaryDetailed(ledger, cfg, options).text;
}

export interface RenderShowOptions {
  commitMetadata?: ReadonlyMap<string, CommitMetadata>;
}

function formatCommitFileSummary(files: string[]): string {
  if (files.length === 0) return "";
  const shown = files.slice(0, FIND_COMMIT_FILES_LIMIT).map((f) => brief(f, 160));
  if (files.length > FIND_COMMIT_FILES_LIMIT) {
    shown.push(`+${files.length - FIND_COMMIT_FILES_LIMIT} more`);
  }
  return ` | files: ${shown.join(", ")}`;
}

export function renderShow(_ledger: Ledger, problem: Problem, options: RenderShowOptions = {}): string {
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
  lines.push(`updated: ${problem.updated_at || ""}`);
  lines.push(`verdicts: ${verdictCounts(problem)}`);
  lines.push("attempts:");
  const commitMeta = options.commitMetadata;
  for (const a of problem.attempts) {
    const flags = a.reverted ? " (reverted)" : "";
    const origin = a.origin ? ` (from ${a.origin})` : "";
    lines.push(`  #${a.attempt} ${a.verdict}${flags}${origin} — ${a.timestamp || ""}`.trimEnd());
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
    if (a.commits && a.commits.length > 0) {
      const hasAnyMeta =
        commitMeta !== undefined && a.commits.some((sha) => commitMeta.has(sha.toLowerCase()));
      if (!hasAnyMeta) {
        lines.push(`     commits: ${a.commits.join(", ")}`);
      } else {
        lines.push("     commits:");
        for (const sha of a.commits) {
          const meta = commitMeta.get(sha.toLowerCase());
          if (meta) {
            const subjectPart = meta.subject ? ` ${brief(meta.subject, 120)}` : "";
            const datePart = meta.date ? ` ${meta.date}` : "";
            lines.push(`       - ${meta.shortSha}${datePart}${subjectPart}${formatCommitFileSummary(meta.files)}`);
          } else {
            lines.push(`       - ${sha}`);
          }
        }
      }
    }
  }
  return lines.join("\n") + "\n";
}

export function renderFind(results: FindMatch[]): string {
  if (results.length === 0) {
    return "No matching problems.\n";
  }
  const lines: string[] = [];
  for (const { problem: p, attempts } of results) {
    lines.push(`${p.id} [${headerBracket(p)}]: ${p.name}`);
    for (const a of attempts) {
      lines.push(`  #${a.attempt} ${a.verdict}: ${oneLine(a.what)}${commitsSuffix(a)}`);
    }
  }
  return lines.join("\n") + "\n";
}
