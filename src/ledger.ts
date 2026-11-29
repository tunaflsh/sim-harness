import * as fs from "node:fs";
import * as path from "node:path";

import { ledgerPath, readJson, SimError, writeJson, type SimConfig } from "./config.js";
import type { ToolReport } from "./tool-gate.js";

export const LEDGER_VERSION = 1;
export const VERDICTS = ["falsified", "partial", "fixed", "regressed"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const TEXT_FIELDS = ["hypothesis", "change", "predicted", "observed"] as const;
export const SOFT_LIMIT_CHARS = 280;
export const BRIEFING_FIELD_LIMIT = 240; // per-field truncation inside the briefing
export const OVERFLOW_MAX_ATTEMPTS = 5; // attempts shown per expanded problem once over budget

export const VERDICT_MARK: Record<Verdict, string> = {
  falsified: "✗",
  partial: "◐",
  fixed: "✓",
  regressed: "↺",
};

const ID_RE = /^\s*[Pp]?\s*(\d+)\s*$/;

export const BRIEFING_TITLE = "## SIM Memory & Project Tools (managed by sim-harness — do not hand-edit)";
export const EXPANDED_HEADING =
  "### Evaluated Problems (DO NOT REPEAT falsified attempts; guard fixed ones from regression)";
export const INDEX_HEADING = "### Other Tracked Problems (index — run `sim show <P#>` before editing)";

export const PULL_RULE =
  "- **Run `sim summary` first** — at the start of every task and after context compaction. It prints the " +
  "current, complete briefing (this synced block stays static or size-capped to preserve prompt caching and " +
  "avoid harness truncation). (No `sim` on PATH? Load the `/sim` skill and run `node <plugin-root>/dist/cli.js summary`.)";

export interface Attempt {
  attempt: number;
  hypothesis: string;
  change: string;
  predicted: string;
  observed: string;
  verdict: Verdict;
  reverted: boolean;
  files: string[];
  evidence: string[];
  harness: string;
  model: string;
  timestamp: string;
  distilled?: boolean;
  origin?: string;
}

export interface Problem {
  id: string;
  name: string;
  archived: boolean;
  tags: string[];
  meta: Record<string, string>;
  ruled_out: string[];
  opened_at: string;
  updated_at: string;
  attempts: Attempt[];
  aka?: string[];
}

export interface Ledger {
  version: number;
  project: string;
  next_id: number;
  aliases: Record<string, string>;
  problems: Problem[];
  [key: string]: unknown;
}

export interface LogAttemptInput {
  hypothesis: string;
  change: string;
  predicted: string;
  observed: string;
  verdict: string;
  pid?: string;
  name?: string;
  reopen?: boolean;
  reverted?: boolean;
  files?: string[];
  evidence?: string[];
  tags?: string[];
  meta?: Record<string, string> | string[];
  harness?: string;
  model?: string;
  metaFields?: string[];
  now?: string;
}

export interface LogResult {
  problem: Problem;
  attempt: Attempt;
  created: boolean;
  reopened: boolean;
  resolvedFrom: string | null;
  warnings: string[];
}

export interface SummaryOptions {
  focus?: string[];
  tags?: string[];
  budget?: number;
  maxChars?: number;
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

export interface ImportOptions {
  archiveResolved?: boolean;
  metaFields?: string[];
  now?: string;
}

export interface ImportResult {
  ledger: Ledger;
  problems_created: number;
  problems_updated: number;
  attempts_added: number;
  attempts_skipped: number;
  ruled_out_added: number;
  ruled_out_skipped: number;
  archived_count: number;
  warnings: string[];
  problem_ids: string[];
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
    aliases: {},
    problems: [],
  };
}

export function normalizeLedger(data: unknown): Ledger {
  if (!isPlainObject(data)) {
    throw new SimError("ledger.json must contain a JSON object");
  }
  const led = newLedger(typeof data.project === "string" ? data.project : String(data.project ?? ""));
  for (const [k, v] of Object.entries(data)) {
    if (!(k in led)) {
      led[k] = v;
    }
  }

  const version = data.version === undefined ? LEDGER_VERSION : data.version;
  if (!isStrictInt(version) || version < 1 || version > LEDGER_VERSION) {
    throw new SimError(`ledger.json version ${JSON.stringify(version)} is unsupported (expected 1..${LEDGER_VERSION})`);
  }

  const rawProblems = data.problems === undefined ? [] : data.problems;
  if (!Array.isArray(rawProblems)) {
    throw new SimError("ledger.json 'problems' must be a list");
  }

  const rawAliases = data.aliases === undefined ? {} : data.aliases;
  if (!isPlainObject(rawAliases)) {
    throw new SimError("ledger.json 'aliases' must be an object");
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
    const ruledOut = raw.ruled_out === undefined ? [] : raw.ruled_out;
    if (!Array.isArray(ruledOut)) {
      throw new SimError(`${id}: 'ruled_out' must be a list`);
    }
    const attempts = raw.attempts === undefined ? [] : raw.attempts;
    if (!Array.isArray(attempts)) {
      throw new SimError(`${id}: 'attempts' must be a list`);
    }
    const meta = raw.meta === undefined ? {} : raw.meta;
    if (!isPlainObject(meta)) {
      throw new SimError(`${id}: 'meta' must be an object`);
    }

    const openedAt = typeof raw.opened_at === "string" ? raw.opened_at : "";
    const updatedAt = typeof raw.updated_at === "string" ? raw.updated_at : openedAt;

    const prob: Problem = {
      id,
      name: typeof raw.name === "string" ? raw.name : id,
      archived,
      tags: tags.map((t) => String(t)),
      meta: Object.fromEntries(Object.entries(meta).map(([k, v]) => [String(k), String(v)])),
      ruled_out: ruledOut.map((r) => String(r)),
      opened_at: openedAt,
      updated_at: updatedAt,
      attempts: attempts.map((a) => ({ ...(a as Attempt) })),
    };
    if (Array.isArray(raw.aka) && raw.aka.length > 0) {
      prob.aka = raw.aka.map((x) => String(x));
    }
    clean.push(prob);
  }

  const ids = clean.map((p) => p.id);
  if (ids.length !== new Set(ids).size) {
    throw new SimError("ledger.json contains duplicate problem ids");
  }

  const aliases: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawAliases)) {
    aliases[canonicalId(k)] = canonicalId(v);
  }

  const used = [
    ...ids.map(idNum),
    ...Object.keys(aliases).map(idNum),
    ...Object.values(aliases).map(idNum),
  ];

  const nxt = isStrictInt(data.next_id) ? data.next_id : 1;
  led.problems = clean;
  led.aliases = aliases;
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

export function resolveAliasChain(ledger: Ledger, pid: string): string {
  let cur = pid;
  const seen = new Set<string>();
  const aliases = ledger.aliases ?? {};
  while (cur in aliases && !seen.has(cur)) {
    seen.add(cur);
    cur = aliases[cur];
  }
  return cur;
}

export function resolveId(ledger: Ledger, pid: unknown): string {
  const asked = canonicalId(pid);
  const cur = resolveAliasChain(ledger, asked);
  if (!ledger.problems.some((p) => p.id === cur)) {
    throw new SimError(`unknown problem ${asked}`);
  }
  return cur;
}

export function getProblem(ledger: Ledger, pid: unknown): Problem {
  const real = resolveId(ledger, pid);
  const found = ledger.problems.find((p) => p.id === real);
  if (!found) {
    throw new SimError(`unknown problem ${canonicalId(pid)}`);
  }
  return found;
}

export function findByName(ledger: Ledger, name: string): Problem | null {
  const key = normalizeName(name);
  if (!key) {
    return null;
  }
  for (const p of ledger.problems) {
    if (normalizeName(p.name) === key || (p.aka ?? []).some((a) => normalizeName(a) === key)) {
      return p;
    }
  }
  return null;
}

export function aliasesOf(ledger: Ledger, pid: string): string[] {
  return Object.keys(ledger.aliases ?? {})
    .filter((a) => resolveAliasChain(ledger, a) === pid)
    .sort((a, b) => idNum(a) - idNum(b));
}

function touch(problem: Problem, now: string): void {
  problem.updated_at = now;
}

// --------------------------------------------------------------------------- mutations

function parseMeta(meta?: Record<string, string> | string[]): Record<string, string> {
  if (!meta) return {};
  if (!Array.isArray(meta)) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(meta)) {
      if (k.trim()) {
        out[k.trim()] = String(v).trim();
      }
    }
    return out;
  }
  const out: Record<string, string> = {};
  for (const item of meta) {
    const eq = item.indexOf("=");
    if (eq === -1) {
      throw new SimError(`--meta expects key=value, got ${JSON.stringify(item)}`);
    }
    const k = item.slice(0, eq).trim();
    const v = item.slice(eq + 1).trim();
    if (!k) {
      throw new SimError(`--meta key must not be empty in ${JSON.stringify(item)}`);
    }
    out[k] = v;
  }
  return out;
}

/**
 * Record one *evaluated* attempt. Problems are created only here (never unattempted).
 * Logging against an archived problem fails with a clear hint unless `reopen: true`.
 */
export function logAttempt(ledger: Ledger, input: LogAttemptInput): LogResult {
  const now = input.now || nowIso();
  if (!isVerdict(input.verdict)) {
    throw new SimError(`--verdict must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(input.verdict)}`);
  }

  const texts: Record<(typeof TEXT_FIELDS)[number], string> = {
    hypothesis: input.hypothesis,
    change: input.change,
    predicted: input.predicted,
    observed: input.observed,
  };
  for (const k of TEXT_FIELDS) {
    const v = texts[k];
    if (typeof v !== "string" || !v.trim()) {
      throw new SimError(`--${k} is required and must be non-empty (only evaluated attempts are logged)`);
    }
  }

  if (input.pid !== undefined && input.name !== undefined) {
    throw new SimError("pass either --id or --name, not both");
  }
  if (input.pid === undefined && (input.name === undefined || !normalizeName(input.name))) {
    throw new SimError('pass --id P# for an existing problem or --name "..." (with letters/digits)');
  }

  const warnings: string[] = [];
  for (const k of TEXT_FIELDS) {
    const len = texts[k].trim().length;
    if (len > SOFT_LIMIT_CHARS) {
      warnings.push(
        `--${k} is ${len} chars (> ${SOFT_LIMIT_CHARS}); keep it to 1-2 sentences and ` +
          "put raw logs/diffs in --evidence files",
      );
    }
  }

  const metaMap = parseMeta(input.meta);
  if (input.metaFields && input.metaFields.length > 0) {
    const allowed = new Set(input.metaFields);
    const unknown = Object.keys(metaMap).filter((k) => !allowed.has(k));
    if (unknown.length > 0) {
      warnings.push(`meta key(s) ${unknown.join(", ")} not in config.meta_fields (${input.metaFields.join(", ")})`);
    }
  }

  let created = false;
  let reopened = false;
  let resolvedFrom: string | null = null;
  let problem: Problem;

  if (input.pid !== undefined) {
    problem = getProblem(ledger, input.pid);
    const asked = canonicalId(input.pid);
    if (problem.id !== asked) {
      resolvedFrom = asked;
    }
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
        meta: {},
        ruled_out: [],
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
      throw new SimError(
        `${problem.id} is archived; pass --reopen to log against and unarchive it (or run \`sim unarchive ${problem.id}\` first)`,
      );
    }
    problem.archived = false;
    reopened = true;
  }

  const maxAttempt = problem.attempts.reduce((mx, a) => Math.max(mx, a.attempt ?? 0), 0);
  const attempt: Attempt = {
    attempt: maxAttempt + 1,
    hypothesis: texts.hypothesis.trim(),
    change: texts.change.trim(),
    predicted: texts.predicted.trim(),
    observed: texts.observed.trim(),
    verdict: input.verdict,
    reverted: Boolean(input.reverted),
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
  Object.assign(problem.meta, metaMap);
  touch(problem, now);
  return { problem, attempt, created, reopened, resolvedFrom, warnings };
}

export function ruleOut(ledger: Ledger, pid: string, text: string, now?: string): { problem: Problem; added: boolean } {
  const line = oneLine(text || "");
  if (!line) {
    throw new SimError("rule-out text must be non-empty");
  }
  const problem = getProblem(ledger, pid);
  const key = normalizeName(line);
  if (problem.ruled_out.some((r) => normalizeName(r) === key)) {
    return { problem, added: false };
  }
  problem.ruled_out.push(line);
  // Distill falsified attempts recorded so far; later falsified attempts remain visible until covered.
  for (const a of problem.attempts) {
    if (a.verdict === "falsified") {
      a.distilled = true;
    }
  }
  touch(problem, now || nowIso());
  return { problem, added: true };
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
  touch(problem, now || nowIso());
  return { problem, changed: true };
}

export function archiveProblem(ledger: Ledger, pid: string, now?: string): { problem: Problem; changed: boolean } {
  return setArchived(ledger, pid, true, now);
}

export function unarchiveProblem(ledger: Ledger, pid: string, now?: string): { problem: Problem; changed: boolean } {
  return setArchived(ledger, pid, false, now);
}

export function merge(ledger: Ledger, src: string, dst: string, now?: string): Problem {
  const ts = now || nowIso();
  const sId = resolveId(ledger, src);
  const dId = resolveId(ledger, dst);
  if (sId === dId) {
    throw new SimError(`${canonicalId(src)} and ${canonicalId(dst)} are already the same problem (${dId})`);
  }
  const s = getProblem(ledger, sId);
  const d = getProblem(ledger, dId);

  const tagged: Array<{ ts: string; order: number; attempt: Attempt }> = [];
  d.attempts.forEach((a, order) => {
    tagged.push({ ts: a.timestamp || "", order, attempt: { ...a } });
  });
  const base = tagged.length;
  s.attempts.forEach((a, order) => {
    const moved: Attempt = { ...a };
    if (!moved.origin) {
      moved.origin = `${sId}#${a.attempt ?? order + 1}`;
    }
    tagged.push({ ts: a.timestamp || "", order: base + order, attempt: moved });
  });
  tagged.sort((a, b) => {
    if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
    return a.order - b.order;
  });
  d.attempts = tagged.map((entry, idx) => ({ ...entry.attempt, attempt: idx + 1 }));

  for (const r of s.ruled_out) {
    if (!d.ruled_out.some((x) => normalizeName(x) === normalizeName(r))) {
      d.ruled_out.push(r);
    }
  }
  for (const t of s.tags) {
    if (!d.tags.includes(t)) {
      d.tags.push(t);
    }
  }
  for (const [k, v] of Object.entries(s.meta)) {
    if (!(k in d.meta)) {
      d.meta[k] = v;
    }
  }

  const aka = d.aka ? [...d.aka] : [];
  const seenNames = new Set<string>([normalizeName(d.name), ...aka.map(normalizeName)]);
  for (const n of [s.name, ...(s.aka ?? [])]) {
    const key = normalizeName(n);
    if (key && !seenNames.has(key)) {
      seenNames.add(key);
      aka.push(n);
    }
  }
  if (aka.length > 0) {
    d.aka = aka;
  } else {
    delete d.aka;
  }

  const opened = [d.opened_at, s.opened_at].filter(Boolean);
  if (opened.length > 0) {
    opened.sort();
    d.opened_at = opened[0];
  }
  // Remain unarchived if either problem was unarchived.
  d.archived = Boolean(s.archived && d.archived);
  touch(d, ts);

  ledger.problems = ledger.problems.filter((p) => p.id !== sId);
  const aliases = ledger.aliases ?? {};
  for (const [k, v] of Object.entries(aliases)) {
    if (v === sId) {
      aliases[k] = dId;
    }
  }
  aliases[sId] = dId;
  ledger.aliases = aliases;
  return d;
}

// --------------------------------------------------------------------------- bulk import

function attemptSignature(a: Pick<Attempt, "hypothesis" | "change" | "predicted" | "observed" | "verdict">): string {
  return [
    oneLine(a.hypothesis).toLowerCase(),
    oneLine(a.change).toLowerCase(),
    oneLine(a.predicted).toLowerCase(),
    oneLine(a.observed).toLowerCase(),
    a.verdict,
  ].join("\0");
}

/**
 * Atomically validate, deduplicate, and bulk-import problems, attempts, and
 * `ruled_out[]` rollups. Operates on a clone of `ledger`; throws `SimError`
 * before any partial mutation if any entry is invalid.
 */
export function importBatch(ledger: Ledger, rawBatch: unknown, options: ImportOptions = {}): ImportResult {
  const now = options.now || nowIso();
  const clone = structuredClone(ledger);

  let rawItems: unknown[];
  if (Array.isArray(rawBatch)) {
    rawItems = rawBatch;
  } else if (isPlainObject(rawBatch) && Array.isArray(rawBatch.problems)) {
    rawItems = rawBatch.problems;
  } else {
    throw new SimError("import batch must be a JSON object with a 'problems' array (or a JSON array of problems)");
  }

  const preExistingIds = new Set(clone.problems.map((p) => p.id));
  const preExistingArchived = new Map(clone.problems.map((p) => [p.id, p.archived]));
  const createdIds = new Set<string>();
  const updatedExistingIds = new Set<string>();
  const touchedOrder: string[] = [];
  const touchedProblems = new Map<string, { problem: Problem; explicitArchived?: boolean; addedNewAttempts: boolean }>();

  let attemptsAdded = 0;
  let attemptsSkipped = 0;
  let ruledOutAdded = 0;
  let ruledOutSkipped = 0;
  const warnings: string[] = [];
  const allowedMeta = options.metaFields && options.metaFields.length > 0 ? new Set(options.metaFields) : null;

  for (let i = 0; i < rawItems.length; i++) {
    const loc = `problems[${i}]`;
    const item = rawItems[i];
    if (!isPlainObject(item)) {
      throw new SimError(`${loc}: must be a JSON object`);
    }

    const hasId = item.id !== undefined && item.id !== null && String(item.id).trim() !== "";
    const hasName = typeof item.name === "string" && normalizeName(item.name).length > 0;
    if (!hasId && !hasName) {
      throw new SimError(`${loc}: must provide a non-empty 'name' (with letters/digits) or an existing 'id'`);
    }

    let explicitArchived: boolean | undefined;
    if (item.archived !== undefined) {
      if (typeof item.archived !== "boolean") {
        throw new SimError(`${loc}: 'archived' must be a boolean`);
      }
      explicitArchived = item.archived;
    }

    let rawTags: string[] = [];
    if (item.tags !== undefined) {
      if (typeof item.tags === "string") {
        rawTags = cleanList([item.tags]);
      } else if (Array.isArray(item.tags) && item.tags.every((t) => typeof t === "string")) {
        rawTags = cleanList(item.tags);
      } else {
        throw new SimError(`${loc}: 'tags' must be a list of strings`);
      }
    }

    let rawMeta: Record<string, string> = {};
    if (item.meta !== undefined) {
      if (!isPlainObject(item.meta)) {
        throw new SimError(`${loc}: 'meta' must be an object`);
      }
      for (const [k, v] of Object.entries(item.meta)) {
        if (!k.trim()) {
          throw new SimError(`${loc}: 'meta' keys must be non-empty`);
        }
        rawMeta[k.trim()] = String(v).trim();
      }
      if (allowedMeta) {
        const unknown = Object.keys(rawMeta).filter((k) => !allowedMeta.has(k));
        if (unknown.length > 0) {
          warnings.push(
            `${loc}: meta key(s) ${unknown.join(", ")} not in config.meta_fields (${options.metaFields!.join(", ")})`,
          );
        }
      }
    }

    let rawRuledOut: string[] = [];
    if (item.ruled_out !== undefined) {
      if (!Array.isArray(item.ruled_out) || !item.ruled_out.every((r) => typeof r === "string" && oneLine(r).length > 0)) {
        throw new SimError(`${loc}: 'ruled_out' must be a list of non-empty strings`);
      }
      rawRuledOut = item.ruled_out.map((r) => oneLine(r));
    }

    let rawAttempts: unknown[];
    if (item.attempts === undefined) {
      rawAttempts = [];
    } else if (Array.isArray(item.attempts)) {
      rawAttempts = item.attempts;
    } else {
      throw new SimError(`${loc}: 'attempts' must be a list`);
    }

    // Validate all attempts in this item first.
    const parsedAttempts: Array<Omit<Attempt, "attempt">> = [];
    for (let j = 0; j < rawAttempts.length; j++) {
      const aloc = `${loc}.attempts[${j}]`;
      const rawA = rawAttempts[j];
      if (!isPlainObject(rawA)) {
        throw new SimError(`${aloc}: must be a JSON object`);
      }
      if (!isVerdict(rawA.verdict)) {
        throw new SimError(`${aloc}: verdict must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(rawA.verdict)}`);
      }
      const fields: Record<(typeof TEXT_FIELDS)[number], string> = {
        hypothesis: "",
        change: "",
        predicted: "",
        observed: "",
      };
      for (const k of TEXT_FIELDS) {
        const v = rawA[k];
        if (typeof v !== "string" || !v.trim()) {
          throw new SimError(`${aloc}: '${k}' is required and must be non-empty (only evaluated attempts are imported)`);
        }
        fields[k] = v.trim();
        if (fields[k].length > SOFT_LIMIT_CHARS) {
          warnings.push(`${aloc}: '${k}' is ${fields[k].length} chars (> ${SOFT_LIMIT_CHARS})`);
        }
      }
      if (rawA.reverted !== undefined && typeof rawA.reverted !== "boolean") {
        throw new SimError(`${aloc}: 'reverted' must be a boolean`);
      }
      if (rawA.files !== undefined && (!Array.isArray(rawA.files) || !rawA.files.every((f) => typeof f === "string"))) {
        throw new SimError(`${aloc}: 'files' must be a list of strings`);
      }
      if (
        rawA.evidence !== undefined &&
        (!Array.isArray(rawA.evidence) || !rawA.evidence.every((e) => typeof e === "string"))
      ) {
        throw new SimError(`${aloc}: 'evidence' must be a list of strings`);
      }
      if (rawA.timestamp !== undefined) {
        if (typeof rawA.timestamp !== "string" || !rawA.timestamp.trim() || Number.isNaN(Date.parse(rawA.timestamp.trim()))) {
          throw new SimError(`${aloc}: 'timestamp' must be a valid ISO timestamp string`);
        }
      }
      if (rawA.harness !== undefined && typeof rawA.harness !== "string") {
        throw new SimError(`${aloc}: 'harness' must be a string`);
      }
      if (rawA.model !== undefined && typeof rawA.model !== "string") {
        throw new SimError(`${aloc}: 'model' must be a string`);
      }

      parsedAttempts.push({
        hypothesis: fields.hypothesis,
        change: fields.change,
        predicted: fields.predicted,
        observed: fields.observed,
        verdict: rawA.verdict,
        reverted: Boolean(rawA.reverted),
        files: cleanPaths(rawA.files as string[] | undefined),
        evidence: cleanPaths(rawA.evidence as string[] | undefined),
        harness: ((rawA.harness as string | undefined) ?? "").trim(),
        model: ((rawA.model as string | undefined) ?? "").trim(),
        timestamp: ((rawA.timestamp as string | undefined) ?? now).trim(),
      });
    }

    // Resolve target problem (by id or normalized name).
    let problem: Problem | null = null;
    if (hasId) {
      try {
        problem = getProblem(clone, item.id);
      } catch (err) {
        throw new SimError(`${loc}: ${(err as Error).message}`);
      }
    } else if (hasName) {
      problem = findByName(clone, item.name as string);
    }

    let isNewProblem = false;
    if (!problem) {
      if (parsedAttempts.length === 0) {
        throw new SimError(`${loc}: new problem must include at least one evaluated attempt`);
      }
      const newId = `P${clone.next_id}`;
      clone.next_id += 1;
      problem = {
        id: newId,
        name: oneLine(item.name as string),
        archived: false,
        tags: [],
        meta: {},
        ruled_out: [],
        opened_at: parsedAttempts[0].timestamp,
        updated_at: parsedAttempts[0].timestamp,
        attempts: [],
      };
      clone.problems.push(problem);
      createdIds.add(newId);
      isNewProblem = true;
    }

    const prevUpdatedAt = problem.updated_at;
    let mutated = false;

    const existingSigs = new Set(problem.attempts.map(attemptSignature));
    let addedAnyAttempt = false;
    for (const a of parsedAttempts) {
      const sig = attemptSignature(a);
      if (existingSigs.has(sig)) {
        attemptsSkipped += 1;
        continue;
      }
      existingSigs.add(sig);
      problem.attempts.push({
        attempt: problem.attempts.length + 1,
        ...a,
      });
      attemptsAdded += 1;
      addedAnyAttempt = true;
      mutated = true;
    }

    // Keep attempts chronologically ordered when timestamps exist and renumber 1..N.
    if (addedAnyAttempt && problem.attempts.length > 1) {
      const indexed = problem.attempts.map((a, order) => ({ a, order }));
      indexed.sort((x, y) => {
        const tx = x.a.timestamp || "";
        const ty = y.a.timestamp || "";
        if (tx !== ty) return tx < ty ? -1 : 1;
        return x.order - y.order;
      });
      problem.attempts = indexed.map((entry, idx) => ({ ...entry.a, attempt: idx + 1 }));
    }

    for (const t of rawTags) {
      if (!problem.tags.includes(t)) {
        problem.tags.push(t);
        mutated = true;
      }
    }
    for (const [k, v] of Object.entries(rawMeta)) {
      if (problem.meta[k] !== v) {
        problem.meta[k] = v;
        mutated = true;
      }
    }

    const attemptTs = problem.attempts.map((a) => a.timestamp).filter(Boolean).sort();
    const ruleOutTs = attemptTs.length > 0 ? attemptTs[attemptTs.length - 1] : now;

    for (const r of rawRuledOut) {
      const { added } = ruleOut(clone, problem.id, r, ruleOutTs);
      if (added) {
        ruledOutAdded += 1;
        mutated = true;
      } else {
        ruledOutSkipped += 1;
      }
    }

    const allTs = [problem.opened_at, ...attemptTs].filter(Boolean).sort();
    if (allTs.length > 0) {
      problem.opened_at = allTs[0];
      problem.updated_at =
        [prevUpdatedAt, problem.updated_at, allTs[allTs.length - 1]].filter(Boolean).sort().at(-1) || now;
    } else if (prevUpdatedAt && (!problem.updated_at || problem.updated_at < prevUpdatedAt)) {
      problem.updated_at = prevUpdatedAt;
    }

    if (!isNewProblem && preExistingIds.has(problem.id) && mutated) {
      updatedExistingIds.add(problem.id);
    }

    if (!touchedProblems.has(problem.id)) {
      touchedOrder.push(problem.id);
      touchedProblems.set(problem.id, { problem, explicitArchived, addedNewAttempts: addedAnyAttempt });
    } else {
      const entry = touchedProblems.get(problem.id)!;
      if (explicitArchived !== undefined) {
        entry.explicitArchived = explicitArchived;
      }
      if (addedAnyAttempt) {
        entry.addedNewAttempts = true;
      }
    }
  }

  let archivedCount = 0;
  for (const { problem, explicitArchived, addedNewAttempts } of touchedProblems.values()) {
    const wasArchived = preExistingArchived.get(problem.id) ?? false;
    let nextArchived = problem.archived;
    if (explicitArchived !== undefined) {
      nextArchived = explicitArchived;
    } else if (options.archiveResolved && problem.attempts.length > 0) {
      const latest = problem.attempts[problem.attempts.length - 1];
      if (latest.verdict === "fixed") {
        nextArchived = true;
      }
    }
    if (nextArchived !== problem.archived) {
      problem.archived = nextArchived;
      if (preExistingIds.has(problem.id)) {
        updatedExistingIds.add(problem.id);
      }
    }
    if (problem.archived && !wasArchived) {
      archivedCount += 1;
    }
    if (wasArchived && problem.archived && addedNewAttempts && explicitArchived === undefined) {
      warnings.push(
        `${problem.id} is archived; new attempt(s) were imported while keeping archived=true ` +
          `(set "archived": false or run \`sim unarchive ${problem.id}\` to surface it)`,
      );
    }
  }

  return {
    ledger: clone,
    problems_created: createdIds.size,
    problems_updated: updatedExistingIds.size,
    attempts_added: attemptsAdded,
    attempts_skipped: attemptsSkipped,
    ruled_out_added: ruledOutAdded,
    ruled_out_skipped: ruledOutSkipped,
    archived_count: archivedCount,
    warnings,
    problem_ids: touchedOrder,
  };
}

// --------------------------------------------------------------------------- search

function attemptText(a: Attempt): string {
  const parts = [
    a.hypothesis ?? "",
    a.change ?? "",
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

function problemText(ledger: Ledger, p: Problem): string {
  const parts = [
    p.id,
    p.name,
    p.archived ? "archived" : "",
    ...(p.aka ?? []),
    ...p.tags,
    ...p.ruled_out,
    ...Object.entries(p.meta).map(([k, v]) => `${k}=${v}`),
    ...aliasesOf(ledger, p.id),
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
    throw new SimError(`--verdict must be among ${VERDICTS.join(", ")}; got ${badVerdicts.sort().join(", ")}`);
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

    const ptext = problemText(ledger, p);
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
    parts.push("archived");
  }
  if (problem.tags.length > 0) {
    parts.push(problem.tags.map((t) => brief(t, 40)).join(", "));
  }
  const metaEntries = Object.entries(problem.meta);
  if (metaEntries.length > 0) {
    parts.push(metaEntries.map(([k, v]) => `${brief(k, 40)}=${brief(v, 80)}`).join(", "));
  }
  parts.push(verdictCounts(problem));
  return parts.join(" | ");
}

function evidenceSuffix(a: Attempt): string {
  const ev = a.evidence ?? [];
  if (ev.length === 0) return "";
  return " [" + ev.map((e) => `\`${brief(e, 120)}\``).join(", ") + "]";
}

export function renderExpanded(problem: Problem, maxAttempts: number | null = null): string[] {
  const lines = [`- **${problem.id}** [${headerBracket(problem)}]: ${brief(problem.name)}`];
  for (const r of problem.ruled_out) {
    lines.push(`  - ✗ ruled out: ${brief(r)}`);
  }

  let hidden = 0;
  const hiddenEv: string[] = [];
  let shown: Attempt[] = [];
  for (const a of problem.attempts) {
    if (problem.ruled_out.length > 0 && a.verdict === "falsified" && a.distilled) {
      hidden += 1;
      for (const e of a.evidence ?? []) {
        if (!hiddenEv.includes(e)) hiddenEv.push(e);
      }
    } else {
      shown.push(a);
    }
  }

  let earlier = 0;
  if (maxAttempts !== null && shown.length > maxAttempts) {
    earlier = shown.length - maxAttempts;
    shown = shown.slice(earlier);
  }
  if (earlier > 0) {
    lines.push(`  - (+${earlier} earlier attempt(s) — \`sim show ${problem.id}\`)`);
  }

  for (const a of shown) {
    const verdict = a.verdict ?? "?";
    const mark = isVerdict(verdict) ? VERDICT_MARK[verdict] : "?";
    const flags = a.reverted ? " (reverted)" : "";
    lines.push(
      `  - A${a.attempt ?? "?"} ${mark} ${verdict}${flags}: ` +
        `${brief(a.hypothesis)} | change: ${brief(a.change)} | ` +
        `observed: ${brief(a.observed)}${evidenceSuffix(a)}`,
    );
  }

  if (hidden > 0) {
    let ev = "";
    if (hiddenEv.length > 0) {
      const evShown = hiddenEv
        .slice(0, 3)
        .map((e) => `\`${brief(e, 120)}\``)
        .join(", ");
      const more = hiddenEv.length > 3 ? ` +${hiddenEv.length - 3} more` : "";
      ev = `; evidence: ${evShown}${more}`;
    }
    lines.push(`  - (+${hidden} falsified attempt(s) distilled above${ev} — \`sim show ${problem.id}\`)`);
  }

  return lines;
}

export function renderIndex(problem: Problem): string {
  return `- **${problem.id}** [${headerBracket(problem)}]: ${brief(problem.name)} -> \`sim show ${problem.id}\``;
}

function buildRules(cfg: SimConfig, pushed: boolean, pointerOnly = false): string[] {
  const rules = ["Rules:"];
  if (pushed) {
    rules.push(PULL_RULE);
  }
  if (pointerOnly) {
    rules.push(
      "- Before testing a hypothesis or modifying a tricky area, check evaluated attempts via " +
        "`sim summary` / `sim show <P#>` / `sim find <query>`. Do not repeat `falsified` attempts " +
        "without new contradicting evidence.",
      "- After testing a hypothesis or landing a non-trivial fix, record the evaluated outcome with " +
        "`sim log ...` (especially falsified/reverted attempts).",
    );
    if (cfg.tools_dir) {
      const td = brief(cfg.tools_dir, 200);
      const sd = brief(cfg.skills_dir || ".agents/skills", 200);
      rules.push(
        `- Before building a helper script, check Registered Tools in \`sim summary\`. Every new reusable script in ` +
          `\`${td}/\` must have \`${sd}/<name>/SKILL.md\`.`,
      );
    }
    return rules;
  }
  rules.push(
    "- Before testing a hypothesis or modifying a tricky area, check the evaluated attempts below " +
      "(run `sim show <P#>` for details). Do not repeat `falsified` attempts without new contradicting evidence.",
    "- After testing a hypothesis or landing a non-trivial fix, record the evaluated outcome with " +
      "`sim log ...` (especially falsified/reverted attempts).",
  );
  if (cfg.tools_dir) {
    const td = brief(cfg.tools_dir, 200);
    const sd = brief(cfg.skills_dir || ".agents/skills", 200);
    rules.push(
      `- Before building a helper script, check Registered Tools below. Every new reusable script in ` +
        `\`${td}/\` must have \`${sd}/<name>/SKILL.md\`.`,
    );
  }
  return rules;
}

function renderStaticPointer(cfg: SimConfig): string {
  return [BRIEFING_TITLE, "", ...buildRules(cfg, true, true)].join("\n") + "\n";
}

export interface ToolSummaryLike {
  registered: Array<{ path: string; description: string; skill_path: string }>;
  failing: Array<{ path: string; problem: string; skill_path: string }>;
}

function toolCount(tools?: ToolReport | ToolSummaryLike | null): number {
  if (!tools) return 0;
  return (tools.registered?.length ?? 0) + (tools.failing?.length ?? 0);
}

function buildToolLines(
  cfg: SimConfig,
  tools?: ToolReport | ToolSummaryLike | null,
  maxTools: number | null = null,
): string[] {
  if (!cfg.tools_dir) return [];
  const td = brief(cfg.tools_dir, 200);
  const skillsDir = brief(cfg.skills_dir || ".agents/skills", 200);
  const header = `### Registered Tools (\`${td}/\` -> \`${skillsDir}/\`)`;
  let entries: string[] = [
    ...(tools?.registered ?? []).map(
      (t) => `- \`${brief(t.path, 200)}\` — ${brief(t.description, 200)} (\`${brief(t.skill_path, 200)}\`)`,
    ),
    ...(tools?.failing ?? []).map(
      (t) =>
        `- \`${brief(t.path, 200)}\` — ⚠ UNDOCUMENTED (${brief(t.problem, 200)}): add \`${brief(t.skill_path, 200)}\``,
    ),
  ];
  if (entries.length === 0) {
    return [header, "- (none yet)"];
  }
  if (maxTools !== null && maxTools < entries.length) {
    const hidden = entries.length - maxTools;
    entries = [...entries.slice(0, maxTools), `- (+${hidden} more tool(s) not pushed here — run \`sim summary\`)`];
  }
  return [header, ...entries];
}

function omissionNote(omitted: Problem[]): string {
  return `- (+${omitted.length} more problem(s) not pushed here to keep this file small — run \`sim summary\`)`;
}

function assemble(
  cfg: SimConfig,
  expanded: Problem[],
  index: Problem[],
  tools: ToolReport | ToolSummaryLike | null | undefined,
  blocks: Map<string, string[]>,
  idxLines: Map<string, string>,
  opts: { pushed: boolean; omitted?: Problem[]; maxTools?: number | null },
): string {
  const omitted = opts.omitted ?? [];
  const out: string[] = [BRIEFING_TITLE, "", ...buildRules(cfg, opts.pushed), "", EXPANDED_HEADING];
  if (expanded.length > 0) {
    for (const p of expanded) {
      out.push(...(blocks.get(p.id) ?? []));
    }
  } else if (index.length === 0 && omitted.length === 0) {
    out.push("- (none yet — record tested hypotheses with `sim log`)");
  } else if (omitted.length > 0) {
    out.push("- (over push_max_chars — run `sim summary` for the full briefing)");
  } else {
    out.push("- (over summary budget — all problems are indexed below; run `sim show <P#>`)");
  }

  if (index.length > 0 || omitted.length > 0) {
    out.push("", INDEX_HEADING);
    for (const p of index) {
      out.push(idxLines.get(p.id) ?? "");
    }
    if (omitted.length > 0) {
      out.push(omissionNote(omitted));
    }
  }

  const toolLines = buildToolLines(cfg, tools, opts.maxTools ?? null);
  if (toolLines.length > 0) {
    out.push("", ...toolLines);
  }
  return out.join("\n") + "\n";
}

function maxFitting(n: number, fits: (k: number) => boolean): number {
  if (n < 0 || !fits(0)) return -1;
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    if (fits(mid)) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

function fitHardCap(
  cfg: SimConfig,
  ranked: Problem[],
  expanded: Problem[],
  tools: ToolReport | ToolSummaryLike | null | undefined,
  blocks: Map<string, string[]>,
  idxLines: Map<string, string>,
  maxChars: number,
): string {
  const render = (exp: Problem[], shown: number, maxTools: number | null = null): string => {
    const expIds = new Set(exp.map((p) => p.id));
    const rest = ranked.filter((p) => !expIds.has(p.id));
    return assemble(cfg, exp, rest.slice(0, shown), tools, blocks, idxLines, {
      pushed: true,
      omitted: rest.slice(shown),
      maxTools,
    });
  };

  for (const exp of [expanded.slice(0, 1), []]) {
    const text = render(exp, ranked.length);
    if (text.length <= maxChars) {
      return text;
    }
  }

  if (ranked.length > 0) {
    const shown = maxFitting(ranked.length - 1, (k) => render([], k).length <= maxChars);
    if (shown >= 0) {
      return render([], shown);
    }
  }

  const nTools = toolCount(tools);
  const maxTools = nTools > 0 ? maxFitting(nTools - 1, (k) => render([], 0, k).length <= maxChars) : -1;
  return render([], 0, Math.max(maxTools, 0));
}

function negTs(ts: string): number {
  if (!ts) return 0;
  const ms = Date.parse(ts);
  return Number.isNaN(ms) ? 0 : -ms;
}

/**
 * Agent-first briefing. All non-archived problems are ranked equally by:
 *   `--focus` -> `--tag` -> most recently updated (`updated_at`) -> highest id.
 * Full push if it fits `budget`; otherwise Push-Index + Pull-Detail compression.
 * When `maxChars === 0`, renders a 100% static pointer-only block (no dynamic counts)
 * so synced instruction files stay untouched after `sim init` (preserving LLM prompt cache).
 * When `maxChars > 0`, renders the *pushed* snapshot (with PULL_RULE + hard cap).
 */
export function renderSummary(
  ledger: Ledger,
  cfg: SimConfig,
  tools?: ToolReport | ToolSummaryLike | null,
  options: SummaryOptions = {},
): string {
  if (options.budget !== undefined && (!isStrictInt(options.budget) || options.budget <= 0)) {
    throw new SimError("summary budget must be a positive integer");
  }
  if (options.maxChars !== undefined && (!isStrictInt(options.maxChars) || options.maxChars < 0)) {
    throw new SimError("max_chars must be a non-negative integer");
  }

  const focusIds = Array.from(new Set((options.focus ?? []).map((f) => resolveId(ledger, f))));

  if (options.maxChars === 0) {
    return renderStaticPointer(cfg);
  }

  const pushed = options.maxChars !== undefined;
  let budget = options.budget ?? cfg.summary_budget_chars ?? 3500;
  if (options.maxChars !== undefined) {
    budget = Math.min(budget, options.maxChars);
  }

  const focusRank = new Map<string, number>();
  focusIds.forEach((id, idx) => focusRank.set(id, idx - focusIds.length));

  const wantTags = new Set(cleanList(options.tags).map((t) => t.toLowerCase()));
  const tagHit = (p: Problem): boolean => wantTags.size > 0 && p.tags.some((t) => wantTags.has(t.toLowerCase()));

  const visible = ledger.problems.filter((p) => !p.archived || focusRank.has(p.id));
  visible.sort((a, b) => {
    const ga = focusRank.has(a.id) ? focusRank.get(a.id)! : tagHit(a) ? 0 : 1;
    const gb = focusRank.has(b.id) ? focusRank.get(b.id)! : tagHit(b) ? 0 : 1;
    if (ga !== gb) return ga - gb;
    const ta = negTs(a.updated_at);
    const tb = negTs(b.updated_at);
    if (ta !== tb) return ta - tb;
    return idNum(b.id) - idNum(a.id);
  });

  const blocks = new Map<string, string[]>();
  const idxLines = new Map<string, string>();
  for (const p of visible) {
    blocks.set(p.id, renderExpanded(p));
    idxLines.set(p.id, renderIndex(p));
  }

  const full = assemble(cfg, visible, [], tools, blocks, idxLines, { pushed });
  if (full.length <= budget) {
    return full;
  }

  // Overflow: Push-Index + Pull-Detail. All non-archived problems compete equally
  // by priority (`--focus` -> `--tag` -> `updated_at`), with at least one expanded.
  for (const p of visible) {
    blocks.set(p.id, renderExpanded(p, OVERFLOW_MAX_ATTEMPTS));
  }
  const expandedIds = new Set<string>(focusIds);
  let guaranteed = expandedIds.size > 0;
  for (const cand of visible) {
    if (expandedIds.has(cand.id)) continue;
    const trial = new Set(expandedIds);
    trial.add(cand.id);
    const exp = visible.filter((p) => trial.has(p.id));
    const idx = visible.filter((p) => !trial.has(p.id));
    if (!guaranteed || assemble(cfg, exp, idx, tools, blocks, idxLines, { pushed }).length <= budget) {
      expandedIds.add(cand.id);
    }
    guaranteed = true;
  }

  const expanded = visible.filter((p) => expandedIds.has(p.id));
  const index = visible.filter((p) => !expandedIds.has(p.id));
  const text = assemble(cfg, expanded, index, tools, blocks, idxLines, { pushed });
  if (options.maxChars === undefined || text.length <= options.maxChars) {
    return text;
  }
  return fitHardCap(cfg, visible, expanded, tools, blocks, idxLines, options.maxChars);
}

export function renderShow(ledger: Ledger, problem: Problem): string {
  const arch = problem.archived ? " [archived]" : "";
  const lines = [`${problem.id}${arch} ${problem.name}`];
  const al = aliasesOf(ledger, problem.id);
  if (al.length > 0) {
    lines.push(`aliases: ${al.join(", ")}`);
  }
  if (problem.aka && problem.aka.length > 0) {
    lines.push(`also known as: ${problem.aka.join("; ")}`);
  }
  if (problem.tags.length > 0) {
    lines.push(`tags: ${problem.tags.join(", ")}`);
  }
  for (const [k, v] of Object.entries(problem.meta)) {
    lines.push(`meta.${k}: ${v}`);
  }
  lines.push(`opened: ${problem.opened_at || ""}  updated: ${problem.updated_at || ""}`);
  lines.push(`verdicts: ${verdictCounts(problem)}`);
  if (problem.ruled_out.length > 0) {
    lines.push("ruled out:");
    for (const r of problem.ruled_out) {
      lines.push(`  - ${r}`);
    }
  }
  lines.push("attempts:");
  for (const a of problem.attempts) {
    const provParts: string[] = [];
    if (a.harness) provParts.push(`harness=${a.harness}`);
    if (a.model) provParts.push(`model=${a.model}`);
    const prov = provParts.length > 0 ? " " + provParts.join(" ") : "";
    const flags = a.reverted ? " (reverted)" : "";
    const origin = a.origin ? ` (from ${a.origin})` : "";
    lines.push(`  #${a.attempt} ${a.verdict}${flags}${origin} — ${a.timestamp || ""}${prov}`.trimEnd());
    for (const k of TEXT_FIELDS) {
      lines.push(`     ${k}: ${a[k] ?? ""}`);
    }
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
      lines.push(`  #${a.attempt} ${a.verdict}: ${oneLine(a.hypothesis)}`);
    }
  }
  return lines.join("\n") + "\n";
}
