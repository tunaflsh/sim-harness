import * as fs from "node:fs";
import * as path from "node:path";

import { ledgerPath, readJson, SimError, writeJson, type SimConfig } from "./config.js";

export const LEDGER_VERSION = 1;
export const VERDICTS = ["falsified", "partial", "fixed", "regressed"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const REQUIRED_TEXT_FIELDS = ["what", "observed"] as const;
export const SOFT_LIMIT_CHARS = 280;
export const BRIEFING_FIELD_LIMIT = 240; // per-field truncation inside the briefing

export const VERDICT_MARK: Record<Verdict, string> = {
  falsified: "✗",
  partial: "◐",
  fixed: "✓",
  regressed: "↺",
};

const ID_RE = /^\s*[Pp]?\s*(\d+)\s*$/;

export const BRIEFING_TITLE = "## SIM Memory & Project Tools (managed by sim-harness — do not hand-edit)";
export const BRIEFING_TITLE_MEMORY_ONLY = "## SIM Memory (managed by sim-harness — do not hand-edit)";
export const SUMMARY_TITLE = "## SIM Memory Briefing";
export const EXPANDED_HEADING = "### Recorded Problems";
export const INDEX_HEADING = "### Recorded Problems (index)";

export const PULL_RULE = "1. Call `summary` (`sim summary`) at task start and after compaction.";

export const SUMMARY_RULES = [
  "How to use these entries:",
  "1. Treat entries as prior experience, not rigid rules.",
  "2. Check an entry's context via `show` for files, evidence, harness, and model before relying on or overriding it.",
  "3. Start from an existing problem when it explains the current failure; open a new problem only when existing entries do not.",
  "4. Revisit a `falsified` attempt only when new evidence or changed code or context justifies it.",
  "5. Revise, replace, or override a `fixed` change when new evidence warrants it, and record the new outcome.",
  "6. Weight entries more heavily when code and conditions still match, and less after major refactors or environment changes.",
  "7. Consolidate entries via `consolidate` only when they share a verified root cause or an entry's framing has drifted—not into broad categories; archive standalone entries via `archive` only when obsolete or no longer applicable, not merely because they are `fixed`.",
];

export interface Attempt {
  attempt: number;
  what: string;
  predicted?: string;
  observed: string;
  verdict: Verdict;
  reverted: boolean;
  files: string[];
  evidence: string[];
  harness: string;
  model: string;
  timestamp: string;
  origin?: string;
}

export interface Problem {
  id: string;
  name: string;
  archived: boolean;
  tags: string[];
  opened_at: string;
  updated_at: string;
  attempts: Attempt[];
  aka?: string[];
  supersedes?: string[];
  superseded_by?: string;
}

export interface Ledger {
  version: number;
  project: string;
  next_id: number;
  problems: Problem[];
  [key: string]: unknown;
}

export interface LogAttemptInput {
  what: string;
  observed: string;
  verdict: string;
  predicted?: string;
  pid?: string;
  name?: string;
  reopen?: boolean;
  reverted?: boolean;
  files?: string[];
  evidence?: string[];
  tags?: string[];
  harness?: string;
  model?: string;
  timestamp?: string;
  now?: string;
}

export interface LogResult {
  problem: Problem;
  attempt: Attempt;
  created: boolean;
  reopened: boolean;
  warnings: string[];
}

export interface ConsolidateInput {
  sources: string[];
  name: string;
  tags?: string[];
  now?: string;
}

export interface SummaryOptions {
  tags?: string[];
  budget?: number;
  pendingLines?: string[];
}

export interface FindOptions {
  tags?: string[];
  verdicts?: string[];
  includeArchived?: boolean;
}

export interface FindMatch {
  problem: Problem;
  attempts: Attempt[];
}

// --------------------------------------------------------------------------- helpers

export function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Deterministic dedup key: lowercase, strip non-alphanumeric punctuation,
 * collapse whitespace.
 */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function canonicalId(text: unknown): string {
  const m = ID_RE.exec(String(text));
  const num = m ? Number(m[1]) : 0;
  if (!m || !Number.isInteger(num) || num <= 0) {
    throw new SimError(`invalid problem id ${JSON.stringify(text)} (expected P<number>)`);
  }
  return `P${num}`;
}

export function idNum(pid: string): number {
  const m = ID_RE.exec(pid);
  return m ? Number(m[1]) : 0;
}

function cleanList(values?: Iterable<string> | null): string[] {
  const out: string[] = [];
  if (!values) return out;
  for (const v of values) {
    for (const part of String(v).split(",")) {
      const trimmed = part.trim();
      if (trimmed && !out.includes(trimmed)) {
        out.push(trimmed);
      }
    }
  }
  return out;
}

function cleanPaths(values?: Iterable<string> | null): string[] {
  const out: string[] = [];
  if (!values) return out;
  for (const v of values) {
    const trimmed = String(v).trim();
    if (trimmed && !out.includes(trimmed)) {
      out.push(trimmed);
    }
  }
  return out;
}

function oneLine(text: unknown): string {
  return String(text ?? "")
    .trim()
    .replace(/\s+/g, " ");
}

function isVerdict(value: unknown): value is Verdict {
  return typeof value === "string" && (VERDICTS as readonly string[]).includes(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStrictInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

// --------------------------------------------------------------------------- persistence

export function newLedger(project = ""): Ledger {
  return {
    version: LEDGER_VERSION,
    project,
    next_id: 1,
    problems: [],
  };
}

function normalizeAttempt(raw: unknown, fallbackNum: number): Attempt {
  const a = isPlainObject(raw) ? raw : {};
  const what = typeof a.what === "string" ? a.what : "";
  const verdict: Verdict = isVerdict(a.verdict) ? a.verdict : "falsified";
  const attempt: Attempt = {
    attempt: isStrictInt(a.attempt) && a.attempt > 0 ? a.attempt : fallbackNum,
    what,
    observed: typeof a.observed === "string" ? a.observed : "",
    verdict,
    reverted: typeof a.reverted === "boolean" ? a.reverted : verdict === "falsified",
    files: Array.isArray(a.files) ? a.files.map((f) => String(f)) : [],
    evidence: Array.isArray(a.evidence) ? a.evidence.map((e) => String(e)) : [],
    harness: typeof a.harness === "string" ? a.harness : "",
    model: typeof a.model === "string" ? a.model : "",
    timestamp: typeof a.timestamp === "string" ? a.timestamp : "",
  };
  if (typeof a.predicted === "string" && a.predicted.trim()) {
    attempt.predicted = a.predicted.trim();
  }
  if (typeof a.origin === "string" && a.origin.trim()) {
    attempt.origin = a.origin.trim();
  }
  return attempt;
}

export function normalizeLedger(data: unknown): Ledger {
  if (!isPlainObject(data)) {
    throw new SimError("ledger.json must contain a JSON object");
  }
  const led = newLedger(typeof data.project === "string" ? data.project : String(data.project ?? ""));

  const version = data.version === undefined ? LEDGER_VERSION : data.version;
  if (!isStrictInt(version) || version < 1 || version > LEDGER_VERSION) {
    throw new SimError(`ledger.json version ${JSON.stringify(version)} is unsupported (expected 1..${LEDGER_VERSION})`);
  }

  const rawProblems = data.problems === undefined ? [] : data.problems;
  if (!Array.isArray(rawProblems)) {
    throw new SimError("ledger.json 'problems' must be a list");
  }

  const clean: Problem[] = [];
  for (const raw of rawProblems) {
    if (!isPlainObject(raw) || raw.id === undefined) {
      throw new SimError("every ledger problem needs an 'id'");
    }
    const id = canonicalId(raw.id);
    let archived = false;
    if (raw.archived !== undefined) {
      if (typeof raw.archived !== "boolean") {
        throw new SimError(`${id}: 'archived' must be a boolean`);
      }
      archived = raw.archived;
    }

    const tags = raw.tags === undefined ? [] : raw.tags;
    if (!Array.isArray(tags)) {
      throw new SimError(`${id}: 'tags' must be a list`);
    }
    const attempts = raw.attempts === undefined ? [] : raw.attempts;
    if (!Array.isArray(attempts)) {
      throw new SimError(`${id}: 'attempts' must be a list`);
    }

    const openedAt = typeof raw.opened_at === "string" ? raw.opened_at : "";
    const updatedAt = typeof raw.updated_at === "string" ? raw.updated_at : openedAt;

    const prob: Problem = {
      id,
      name: typeof raw.name === "string" ? raw.name : id,
      archived,
      tags: tags.map((t) => String(t)),
      opened_at: openedAt,
      updated_at: updatedAt,
      attempts: attempts.map((a, idx) => normalizeAttempt(a, idx + 1)),
    };
    if (Array.isArray(raw.aka) && raw.aka.length > 0) {
      prob.aka = raw.aka.map((x) => String(x));
    }
    if (Array.isArray(raw.supersedes) && raw.supersedes.length > 0) {
      prob.supersedes = raw.supersedes.map((x) => canonicalId(x));
    }
    if (typeof raw.superseded_by === "string" && raw.superseded_by.trim()) {
      prob.superseded_by = canonicalId(raw.superseded_by);
    }
    clean.push(prob);
  }

  const ids = clean.map((p) => p.id);
  if (ids.length !== new Set(ids).size) {
    throw new SimError("ledger.json contains duplicate problem ids");
  }

  const used = ids.map(idNum);
  const nxt = isStrictInt(data.next_id) ? data.next_id : 1;
  led.problems = clean;
  led.next_id = Math.max(nxt, 1, ...used.map((u) => u + 1));
  led.version = LEDGER_VERSION;
  return led;
}

export function loadLedger(root: string): Ledger {
  const lp = ledgerPath(root);
  if (!fs.existsSync(lp)) {
    return newLedger(path.basename(path.resolve(root)));
  }
  return normalizeLedger(readJson(lp));
}

export function saveLedger(root: string, ledger: Ledger): void {
  writeJson(ledgerPath(root), ledger);
}

// --------------------------------------------------------------------------- lookup

export function resolveId(ledger: Ledger, pid: unknown): string {
  const asked = canonicalId(pid);
  if (!ledger.problems.some((p) => p.id === asked)) {
    throw new SimError(`unknown problem ${asked}`);
  }
  return asked;
}

export function getProblem(ledger: Ledger, pid: unknown): Problem {
  const real = resolveId(ledger, pid);
  const found = ledger.problems.find((p) => p.id === real);
  if (!found) {
    throw new SimError(`unknown problem ${canonicalId(pid)}`);
  }
  return found;
}

function problemMatchesName(p: Problem, key: string): boolean {
  return normalizeName(p.name) === key || (p.aka ?? []).some((a) => normalizeName(a) === key);
}

export function findByName(ledger: Ledger, name: string): Problem | null {
  const key = normalizeName(name);
  if (!key) {
    return null;
  }
  // Prefer active problems over archived ones, and non-superseded over superseded.
  for (const p of ledger.problems) {
    if (!p.archived && problemMatchesName(p, key)) return p;
  }
  for (const p of ledger.problems) {
    if (p.archived && !p.superseded_by && problemMatchesName(p, key)) return p;
  }
  for (const p of ledger.problems) {
    if (p.archived && p.superseded_by && problemMatchesName(p, key)) return p;
  }
  return null;
}

function touch(problem: Problem, now: string): void {
  problem.updated_at = now;
}

// --------------------------------------------------------------------------- mutations

/**
 * Record one *evaluated* attempt. Problems are created only here (never unattempted).
 * Logging against an archived problem fails with a clear hint unless `reopen: true`.
 */
export function logAttempt(ledger: Ledger, input: LogAttemptInput): LogResult {
  let now: string;
  if (input.timestamp !== undefined) {
    const trimmed = typeof input.timestamp === "string" ? input.timestamp.trim() : "";
    if (!trimmed || Number.isNaN(Date.parse(trimmed))) {
      throw new SimError("'timestamp' must be a valid ISO timestamp string");
    }
    now = trimmed;
  } else {
    now = input.now || nowIso();
  }
  if (!isVerdict(input.verdict)) {
    throw new SimError(`verdict must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(input.verdict)}`);
  }

  const requiredTexts: Record<(typeof REQUIRED_TEXT_FIELDS)[number], string> = {
    what: input.what,
    observed: input.observed,
  };
  for (const k of REQUIRED_TEXT_FIELDS) {
    const v = requiredTexts[k];
    if (typeof v !== "string" || !v.trim()) {
      throw new SimError(`'${k}' is required and must be non-empty (only evaluated attempts are logged)`);
    }
  }
  if (input.predicted !== undefined && typeof input.predicted !== "string") {
    throw new SimError("'predicted' must be a string");
  }
  const predictedTrimmed = typeof input.predicted === "string" ? input.predicted.trim() : "";

  if (input.pid !== undefined && input.name !== undefined) {
    throw new SimError("pass either 'id' or 'name', not both");
  }
  if (input.pid === undefined && (input.name === undefined || !normalizeName(input.name))) {
    throw new SimError("pass 'id' (P#) for an existing problem or a non-empty 'name' (with letters/digits)");
  }

  const warnings: string[] = [];
  const checkLengths: Array<[string, string]> = [
    ["what", requiredTexts.what.trim()],
    ...(predictedTrimmed ? ([["predicted", predictedTrimmed]] as Array<[string, string]>) : []),
    ["observed", requiredTexts.observed.trim()],
  ];
  for (const [k, text] of checkLengths) {
    if (text.length > SOFT_LIMIT_CHARS) {
      warnings.push(
        `'${k}' is ${text.length} chars (> ${SOFT_LIMIT_CHARS}); keep it to 1-2 sentences and ` +
          "put raw logs/diffs in evidence files",
      );
    }
  }

  let created = false;
  let reopened = false;
  let problem: Problem;

  if (input.pid !== undefined) {
    problem = getProblem(ledger, input.pid);
  } else {
    const existing = findByName(ledger, input.name!);
    if (existing) {
      problem = existing;
    } else {
      const newId = `P${ledger.next_id}`;
      ledger.next_id += 1;
      problem = {
        id: newId,
        name: oneLine(input.name!),
        archived: false,
        tags: [],
        opened_at: now,
        updated_at: now,
        attempts: [],
      };
      ledger.problems.push(problem);
      created = true;
    }
  }

  if (!created && problem.archived) {
    if (!input.reopen) {
      if (problem.superseded_by) {
        throw new SimError(
          `${problem.id} is archived (superseded by ${problem.superseded_by}); log against ${problem.superseded_by} or pass reopen (--reopen / reopen: true)`,
        );
      }
      throw new SimError(
        `${problem.id} is archived; pass reopen (--reopen / reopen: true) to log against and unarchive it (or unarchive ${problem.id} first)`,
      );
    }
    problem.archived = false;
    delete problem.superseded_by;
    reopened = true;
  }

  const maxAttempt = problem.attempts.reduce((mx, a) => Math.max(mx, a.attempt ?? 0), 0);
  const reverted = input.reverted !== undefined ? Boolean(input.reverted) : input.verdict === "falsified";
  const attempt: Attempt = {
    attempt: maxAttempt + 1,
    what: requiredTexts.what.trim(),
    ...(predictedTrimmed ? { predicted: predictedTrimmed } : {}),
    observed: requiredTexts.observed.trim(),
    verdict: input.verdict,
    reverted,
    files: cleanPaths(input.files),
    evidence: cleanPaths(input.evidence),
    harness: (input.harness ?? "").trim(),
    model: (input.model ?? "").trim(),
    timestamp: now,
  };

  problem.attempts.push(attempt);
  for (const t of cleanList(input.tags)) {
    if (!problem.tags.includes(t)) {
      problem.tags.push(t);
    }
  }
  if (!problem.opened_at || now < problem.opened_at) {
    problem.opened_at = now;
  }
  if (!problem.updated_at || now > problem.updated_at) {
    touch(problem, now);
  }
  return { problem, attempt, created, reopened, warnings };
}

export function setArchived(
  ledger: Ledger,
  pid: string,
  archived: boolean,
  now?: string,
): { problem: Problem; changed: boolean } {
  const problem = getProblem(ledger, pid);
  if (problem.archived === archived) {
    return { problem, changed: false };
  }
  problem.archived = archived;
  if (!archived) {
    delete problem.superseded_by;
  }
  touch(problem, now || nowIso());
  return { problem, changed: true };
}

export function archiveProblem(ledger: Ledger, pid: string, now?: string): { problem: Problem; changed: boolean } {
  return setArchived(ledger, pid, true, now);
}

export function unarchiveProblem(ledger: Ledger, pid: string, now?: string): { problem: Problem; changed: boolean } {
  return setArchived(ledger, pid, false, now);
}

/**
 * Non-destructively generalize or re-scope one or more existing problems into a new active problem.
 * All source attempts and metadata are merged deterministically; source problems remain intact on
 * disk, marked `archived: true` with `superseded_by` pointing to the new problem.
 */
export function consolidateProblems(ledger: Ledger, input: ConsolidateInput): Problem {
  const ts = input.now || nowIso();
  const title = oneLine(input.name);
  const titleKey = normalizeName(title);
  if (!title || !titleKey) {
    throw new SimError("'name' must contain at least one letter or digit");
  }
  if (!Array.isArray(input.sources) || input.sources.length === 0) {
    throw new SimError("'sources' must contain at least one problem ID");
  }

  const sourceIds: string[] = [];
  const sourceSet = new Set<string>();
  const sourceProblems: Problem[] = [];
  for (const raw of input.sources) {
    const id = resolveId(ledger, raw);
    if (sourceSet.has(id)) {
      throw new SimError(`duplicate source problem ${id}`);
    }
    const prob = getProblem(ledger, id);
    if (prob.superseded_by) {
      throw new SimError(`${prob.id} was already superseded by ${prob.superseded_by}; consolidate ${prob.superseded_by} instead`);
    }
    sourceSet.add(id);
    sourceIds.push(id);
    sourceProblems.push(prob);
  }

  for (const p of ledger.problems) {
    if (!p.archived && !sourceSet.has(p.id) && problemMatchesName(p, titleKey)) {
      throw new SimError(`name matches existing active problem ${p.id}; include ${p.id} in sources or choose a distinct name`);
    }
  }

  const tagged: Array<{ ts: string; order: number; attempt: Attempt }> = [];
  let order = 0;
  for (const s of sourceProblems) {
    s.attempts.forEach((a, idx) => {
      const copied: Attempt = {
        ...a,
        files: [...(a.files ?? [])],
        evidence: [...(a.evidence ?? [])],
      };
      if (!copied.origin) {
        copied.origin = `${s.id}#${a.attempt ?? idx + 1}`;
      }
      tagged.push({ ts: copied.timestamp || "", order: order++, attempt: copied });
    });
  }
  tagged.sort((a, b) => {
    if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
    return a.order - b.order;
  });
  const attempts = tagged.map((entry, idx) => ({ ...entry.attempt, attempt: idx + 1 }));

  const tags: string[] = [];
  for (const s of sourceProblems) {
    for (const t of s.tags) {
      if (!tags.includes(t)) tags.push(t);
    }
  }
  for (const t of cleanList(input.tags)) {
    if (!tags.includes(t)) tags.push(t);
  }

  const aka: string[] = [];
  const seenNames = new Set<string>([titleKey]);
  for (const s of sourceProblems) {
    for (const n of [s.name, ...(s.aka ?? [])]) {
      const key = normalizeName(n);
      if (key && !seenNames.has(key)) {
        seenNames.add(key);
        aka.push(n);
      }
    }
  }

  const openedCandidates = sourceProblems.map((s) => s.opened_at).filter(Boolean).sort();
  const openedAt = openedCandidates[0] ?? ts;

  const newId = `P${ledger.next_id}`;
  ledger.next_id += 1;

  const created: Problem = {
    id: newId,
    name: title,
    archived: false,
    tags,
    opened_at: openedAt,
    updated_at: ts,
    attempts,
    supersedes: sourceIds,
    ...(aka.length > 0 ? { aka } : {}),
  };

  for (const s of sourceProblems) {
    s.archived = true;
    s.superseded_by = newId;
  }

  ledger.problems.push(created);
  return created;
}

// --------------------------------------------------------------------------- search

function attemptText(a: Attempt): string {
  const parts = [
    a.what ?? "",
    a.predicted ?? "",
    a.observed ?? "",
    a.verdict ?? "",
    a.harness ?? "",
    a.model ?? "",
    ...(a.files ?? []),
    ...(a.evidence ?? []),
  ];
  return parts.join(" ").toLowerCase();
}

function problemText(p: Problem): string {
  const parts = [
    p.id,
    p.name,
    p.archived ? "archived" : "",
    p.superseded_by ?? "",
    ...(p.supersedes ?? []),
    ...(p.aka ?? []),
    ...p.tags,
  ];
  return parts.join(" ").toLowerCase();
}

export function find(ledger: Ledger, query = "", options: FindOptions = {}): FindMatch[] {
  const tokens = (query || "")
    .split(/\s+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  const wantTags = new Set(cleanList(options.tags).map((t) => t.toLowerCase()));
  const wantVerdicts = new Set(cleanList(options.verdicts));
  const badVerdicts = Array.from(wantVerdicts).filter((v) => !isVerdict(v));
  if (badVerdicts.length > 0) {
    throw new SimError(`verdict must be one of ${VERDICTS.join(", ")}; got ${badVerdicts.sort().join(", ")}`);
  }

  const results: FindMatch[] = [];
  const sortedProblems = [...ledger.problems].sort((a, b) => idNum(a.id) - idNum(b.id));
  for (const p of sortedProblems) {
    if (p.archived && !options.includeArchived) {
      continue;
    }
    if (wantTags.size > 0) {
      const pTags = new Set(p.tags.map((t) => t.toLowerCase()));
      let allMatch = true;
      for (const wt of wantTags) {
        if (!pTags.has(wt)) {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) continue;
    }

    let attempts = p.attempts;
    if (wantVerdicts.size > 0) {
      attempts = attempts.filter((a) => wantVerdicts.has(a.verdict));
      if (attempts.length === 0) continue;
    }

    const ptext = problemText(p);
    const atexts = attempts.map(attemptText);
    const haystack = ptext + " " + atexts.join(" ");
    if (!tokens.every((t) => haystack.includes(t))) {
      continue;
    }

    const matched =
      tokens.length > 0 ? attempts.filter((_, idx) => tokens.some((t) => atexts[idx].includes(t))) : [...attempts];
    results.push({ problem: p, attempts: matched });
  }
  return results;
}

// --------------------------------------------------------------------------- rendering

function brief(text: unknown, limit = BRIEFING_FIELD_LIMIT): string {
  let s = oneLine(text).replace(/<!--/g, "&lt;!--").replace(/-->/g, "--&gt;");
  if (s.length > limit) {
    s = s.slice(0, limit - 1).trimEnd() + "…";
  }
  return s;
}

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

function evidenceSuffix(a: Attempt): string {
  const ev = a.evidence ?? [];
  if (ev.length === 0) return "";
  return " [" + ev.map((e) => `\`${brief(e, 120)}\``).join(", ") + "]";
}

export function renderExpanded(problem: Problem): string[] {
  const lines = [`- **${problem.id}** [${headerBracket(problem)}]: ${brief(problem.name)}${supersedesSuffix(problem)}`];

  for (const a of problem.attempts) {
    const verdict = a.verdict ?? "?";
    const mark = isVerdict(verdict) ? VERDICT_MARK[verdict] : "?";
    const flags = a.reverted ? " (reverted)" : "";
    lines.push(
      `  - A${a.attempt ?? "?"} ${mark} ${verdict}${flags}: ` +
        `${brief(a.what)} | observed: ${brief(a.observed)}${evidenceSuffix(a)}`,
    );
  }

  return lines;
}

export function renderIndex(problem: Problem): string {
  return `- **${problem.id}** [${headerBracket(problem)}]: ${brief(problem.name)}${supersedesSuffix(problem)} -> \`sim show ${problem.id}\``;
}

function buildPointerRules(cfg: SimConfig): string[] {
  if (cfg.tools_dir) {
    const td = brief(cfg.tools_dir, 200);
    const sd = brief(cfg.skills_dir || ".agents/skills", 200);
    return [
      PULL_RULE,
      `2. Workers queue substantive tested or awaiting-feedback attempts via \`queue\` (\`sim queue\`) and draft new or updated tool skills in \`.sim/skill-drafts/<stem>.md\` (matching the script filename stem or tool dir name, with \`name\` and \`description\` frontmatter). Workers do not edit \`${sd}/\` or run \`log\`, \`promote\`, \`archive\`, or \`consolidate\`.`,
      `3. Check available skills and \`${td}/\` before writing a helper script.`,
      "4. The coordinator (or solo agent) reviews and accepts or dismisses queued entries and skill drafts via `promote` (`sim promote`), logs directly verified attempts via `log` (`sim log`), and uses `queue` when awaiting delayed feedback.",
    ];
  }
  return [
    PULL_RULE,
    "2. Workers queue substantive tested or awaiting-feedback attempts via `queue` (`sim queue`) and do not run `log`, `promote`, `archive`, or `consolidate`.",
    "3. The coordinator (or solo agent) reviews and accepts or dismisses queued entries via `promote` (`sim promote`), logs directly verified attempts via `log` (`sim log`), and uses `queue` when awaiting delayed feedback.",
  ];
}

export function renderStaticPointer(cfg: SimConfig): string {
  const title = cfg.tools_dir ? BRIEFING_TITLE : BRIEFING_TITLE_MEMORY_ONLY;
  return [title, "", ...buildPointerRules(cfg)].join("\n") + "\n";
}

function negTs(ts: string): number {
  if (!ts) return 0;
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
export function renderSummary(
  ledger: Ledger,
  cfg: SimConfig,
  options: SummaryOptions = {},
): string {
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
    fullLines.push(`- (no non-archived problems match tags: ${tagList})`);
  } else {
    fullLines.push("- (none yet — record tested attempts with `log` / `sim log` or `queue` / `sim queue`)");
  }
  const full = [...fullLines, ...pendingSuffix].join("\n") + "\n";

  if (visible.length === 0 || full.length <= budget) {
    return full;
  }

  const indexLines = [
    ...header,
    INDEX_HEADING,
    `Note: full output (${full.length} chars) exceeded budget (${budget} chars); showing all ${visible.length} problem(s) as 1-line index entries. Inspect entries with \`show\` (\`sim show P1 P2\`), or filter with \`tags\` / \`find\`.`,
    ...visible.map((p) => renderIndex(p)),
    ...pendingSuffix,
  ];
  return indexLines.join("\n") + "\n";
}

export interface ShowEntry {
  asked: string;
  problem: Problem;
}

export function resolveShowIds(
  ledger: Ledger,
  rawIds: string[],
): { tokens: string[]; entries: ShowEntry[] } {
  const tokens: string[] = [];
  for (const raw of rawIds) {
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (trimmed) {
        tokens.push(trimmed);
      }
    }
  }
  const entries: ShowEntry[] = [];
  const seen = new Set<string>();
  for (const tok of tokens) {
    const asked = canonicalId(tok);
    const problem = getProblem(ledger, asked);
    if (seen.has(problem.id)) {
      continue;
    }
    seen.add(problem.id);
    entries.push({ asked, problem });
  }
  return { tokens, entries };
}

export function renderShowMany(ledger: Ledger, entries: ShowEntry[]): string {
  return entries.map(({ problem }) => renderShow(ledger, problem)).join("\n");
}

export function renderShow(_ledger: Ledger, problem: Problem): string {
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
    const provParts: string[] = [];
    if (a.harness) provParts.push(`harness=${a.harness}`);
    if (a.model) provParts.push(`model=${a.model}`);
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

export function renderFind(results: FindMatch[]): string {
  if (results.length === 0) {
    return "No matching problems.\n";
  }
  const lines: string[] = [];
  for (const { problem: p, attempts } of results) {
    lines.push(`${p.id} [${headerBracket(p)}]: ${p.name}`);
    for (const a of attempts) {
      lines.push(`  #${a.attempt} ${a.verdict}: ${oneLine(a.what)}`);
    }
  }
  return lines.join("\n") + "\n";
}
