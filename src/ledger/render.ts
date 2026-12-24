import { type SimConfig } from "../config.js";
import { SimError } from "../core/errors.js";
import { FIND_COMMIT_FILES_LIMIT, type CommitMetadata } from "../core/git.js";
import { brief, isStrictInt, oneLine } from "../core/utils.js";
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

export const PULL_RULE =
  "1. Call `summary` at task start and after compaction to load SIM rules, tooling conventions, and experiment memory (pass `extra_cwds` when working across multiple SIM repos).";
export const DEFAULT_QUEUE_RULE =
  "Record non-obvious root causes and recurring regressions via `record`; skip routine fixes, features, and refactors.";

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
  "1. Treat entries as prior experience, not rigid rules. Use `git show <sha>` for `[@abc1234]` commits or `find` by ID for full details; verify prior claims after major refactors or environment changes.",
  "2. Keep one specific root cause per `P#`: reuse `id: \"P#\"` on `record` when the failure matches that specific problem or root cause, else open a new `P#` via `name`. Never dump unrelated fixes or wave/milestone changelogs into a catch-all `P#` or bundle them in one call.",
  "3. Log failed or reverted hypotheses as separate `verdict: \"falsified\"` attempts rather than burying them in `fixed`; revisit `falsified` or revise `fixed` on the same `P#` when new evidence warrants it.",
  "4. Use `consolidate` only for a verified shared root cause or drifted framing, and `archive` only for obsolete entries (not merely `fixed`).",
  "5. Recording modes: commit fixes first unless `backfill: true` (pass `commits` on backfills). Solo/coordinators use 1-step `record` with `promote: true`, `id`/`name`, `what`, `observed`, and `verdict` (auto-commits `.sim/ledger.json`—no extra `summary` or ledger commit), review queues via `summary` (`include_queue: true`), and finalize drafts via `check_tools` (`promote: true`/`dismiss: true`). Workers omit `promote` to stage `Q#` and draft skills in `.sim/skill-drafts/<name>.md`.",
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

function escapeMarkers(text: string): string {
  return text.replace(/<!--/g, "&lt;!--").replace(/-->/g, "--&gt;");
}

function formatQueueRuleText(cfg: SimConfig): string {
  const custom = escapeMarkers(oneLine(cfg.queue_rule ?? "").replace(/^2\.\s+/, ""));
  return custom || DEFAULT_QUEUE_RULE;
}

function formatToolRuleText(cfg: SimConfig): string {
  const custom = escapeMarkers(oneLine(cfg.tool_rule ?? "").replace(/^3\.\s+/, ""));
  return custom || defaultToolRule(cfg.tools_dir, cfg.skills_dir);
}

function renderRepoPolicies(cfg: SimConfig): string[] {
  return [
    `- Recording policy: ${formatQueueRuleText(cfg)}`,
    `- Tooling policy: ${formatToolRuleText(cfg)}`,
  ];
}

function buildPointerRules(cfg: SimConfig): string[] {
  const sd = brief(cfg.skills_dir || ".agents/skills", 200);
  return [
    PULL_RULE,
    `2. Subagents, workers, and internal coordinators: never edit \`${sd}/\` directly, pass \`promote: true\` or \`dismiss: true\` on \`record\` or \`check_tools\`, or run \`archive\` or \`consolidate\`; stage attempts via \`record\` without \`promote\` and draft skills in \`.sim/skill-drafts/<name>.md\`.`,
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

  const visible = ledger.problems.filter((p) => !p.archived);
  visible.sort((a, b) => {
    const ta = negTs(a.updated_at);
    const tb = negTs(b.updated_at);
    if (ta !== tb) return ta - tb;
    return idNum(b.id) - idNum(a.id);
  });

  const shownIds = visible.map((p) => p.id);
  const includeSharedRules = options.includeSharedRules !== false;
  const header: string[] = [];
  if (includeSharedRules) {
    header.push(SUMMARY_TITLE, "", ...SUMMARY_RULES, "");
  }
  if (options.workspaceHeading) {
    header.push(`## Workspace: ${escapeMarkers(oneLine(options.workspaceHeading))}`);
  }
  header.push(...renderRepoPolicies(cfg), "");

  const pendingSuffix =
    options.pendingLines && options.pendingLines.length > 0 ? ["", ...options.pendingLines] : [];

  const fullLines = [...header, EXPANDED_HEADING];
  if (visible.length > 0) {
    for (const p of visible) {
      fullLines.push(...renderExpanded(p));
    }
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
    `Note: full output is ${full.length} chars, over the ${budget}-char budget; showing all ${visible.length} ${problemWord} as a 1-line index. Inspect entries with \`find\` by ID, or search with \`query\`.`,
    ...visible.map((p) => renderIndex(p)),
    ...pendingSuffix,
  ];
  const indexText = indexLines.join("\n") + "\n";
  return { text: indexText, mode: "index", chars: indexText.length, budget, shownIds };
}

export function renderSharedSummaryHeader(): string {
  return [SUMMARY_TITLE, "", ...SUMMARY_RULES].join("\n") + "\n";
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
