import { SimError } from "../core/errors.js";
import { normalizeCommitShas } from "../core/git.js";
import { cleanList, cleanPaths, nowIso, oneLine } from "../core/utils.js";
import {
  findByName,
  getProblem,
  idNum,
  normalizeName,
  problemMatchesName,
  resolveId,
} from "./store.js";
import {
  isVerdict,
  SOFT_LIMIT_CHARS,
  VERDICTS,
  type Attempt,
  type ConsolidateInput,
  type FindMatch,
  type FindOptions,
  type Ledger,
  type LogAttemptInput,
  type LogResult,
  type Problem,
} from "./types.js";

export const REQUIRED_TEXT_FIELDS = ["what", "observed"] as const;

export const HIGH_ATTEMPT_WARNING_THRESHOLD = 8;

export const WAVE_CHANGELOG_PREFIX_RE = /^\s*(?:wave|sprint|milestone|phase)\s+\d+\s*[:\-–—]/i;

export const BURIED_FALSIFIED_RE =
  /\b(?:reverted|falsified|first tried|initially tried|did not fix|didn't fix|does not fix|dead end)\b/i;

export interface AttemptHygieneInput {
  targetProblem?: Pick<Problem, "id" | "attempts"> | null;
  name?: string;
  what: string;
  observed?: string;
  verdict?: string;
}

export function collectFieldLengthWarnings(fields: Array<[string, string]>): string[] {
  const warnings: string[] = [];
  for (const [field, text] of fields) {
    if (text.length > SOFT_LIMIT_CHARS) {
      warnings.push(
        `'${field}' is ${text.length} chars (> ${SOFT_LIMIT_CHARS}); keep it to 1-2 sentences and ` +
          "put raw logs/diffs in evidence files",
      );
    }
  }
  return warnings;
}

export function collectAttemptHygieneWarnings(input: AttemptHygieneInput): string[] {
  const warnings: string[] = [];

  if (input.targetProblem && input.targetProblem.attempts.length >= HIGH_ATTEMPT_WARNING_THRESHOLD) {
    warnings.push(
      `${input.targetProblem.id} already has ${input.targetProblem.attempts.length} attempts; confirm this shares the exact same root cause rather than an unrelated fix or wave changelog—otherwise open a new P# via 'name' or split/archive catch-all entries`,
    );
  }

  const waveFields: string[] = [];
  if (input.name && WAVE_CHANGELOG_PREFIX_RE.test(input.name)) {
    waveFields.push("'name'");
  }
  if (WAVE_CHANGELOG_PREFIX_RE.test(input.what)) {
    waveFields.push("'what'");
  }
  if (waveFields.length > 0) {
    warnings.push(
      `${waveFields.join(" and ")} starts with a wave/milestone changelog prefix; do not batch wave changelogs under one attempt or P#—record each distinct root cause separately`,
    );
  }

  if (input.verdict === "fixed" || input.verdict === "partial") {
    const observed = input.observed ?? "";
    if (BURIED_FALSIFIED_RE.test(input.what) || BURIED_FALSIFIED_RE.test(observed)) {
      warnings.push(
        `'${input.verdict}' attempt mentions a reverted or failed earlier try; record falsified hypotheses as separate verdict='falsified' attempts instead of burying them inside a '${input.verdict}' entry`,
      );
    }
  }

  return warnings;
}

function touch(problem: Problem, now: string): void {
  problem.updated_at = now;
}

/**
 * Record one *evaluated* attempt. Problems are created only here (never unattempted).
 * Logging against an archived problem fails with a clear hint to unarchive it first.
 */
function compareIsoTimestamps(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    return ta - tb;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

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

  const warnings = collectFieldLengthWarnings([
    ["what", requiredTexts.what.trim()],
    ...(predictedTrimmed ? ([["predicted", predictedTrimmed]] as Array<[string, string]>) : []),
    ["observed", requiredTexts.observed.trim()],
  ]);

  const commits = normalizeCommitShas(input.commits, "commits");

  let created = false;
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
        updated_at: now,
        attempts: [],
      };
      ledger.problems.push(problem);
      created = true;
    }
  }

  if (!created && problem.archived) {
    if (problem.superseded_by) {
      throw new SimError(
        `${problem.id} is archived (superseded by ${problem.superseded_by}); log against ${problem.superseded_by} or unarchive ${problem.id} first`,
      );
    }
    throw new SimError(
      `${problem.id} is archived; unarchive ${problem.id} first via \`archive\` with \`archived: false\` or \`sim archive ${problem.id} --unarchive\``,
    );
  }

  warnings.push(
    ...collectAttemptHygieneWarnings({
      targetProblem: created ? null : problem,
      name: input.name !== undefined ? oneLine(input.name) : undefined,
      what: requiredTexts.what.trim(),
      observed: requiredTexts.observed.trim(),
      verdict: input.verdict,
    }),
  );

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
    ...(commits.length > 0 ? { commits } : {}),
    timestamp: now,
  };

  problem.attempts.push(attempt);
  if (!problem.updated_at || compareIsoTimestamps(now, problem.updated_at) > 0) {
    touch(problem, now);
  }
  return { problem, attempt, created, warnings };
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
        ...(a.commits && a.commits.length > 0 ? { commits: [...a.commits] } : {}),
      };
      if (!copied.origin) {
        copied.origin = `${s.id}#${a.attempt ?? idx + 1}`;
      }
      tagged.push({ ts: copied.timestamp || "", order: order++, attempt: copied });
    });
  }
  tagged.sort((a, b) => {
    const cmp = compareIsoTimestamps(a.ts, b.ts);
    if (cmp !== 0) return cmp;
    return a.order - b.order;
  });
  const attempts = tagged.map((entry, idx) => ({ ...entry.attempt, attempt: idx + 1 }));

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

  const newId = `P${ledger.next_id}`;
  ledger.next_id += 1;

  const created: Problem = {
    id: newId,
    name: title,
    archived: false,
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

function attemptText(a: Attempt): string {
  const parts = [
    a.what ?? "",
    a.predicted ?? "",
    a.observed ?? "",
    a.verdict ?? "",
    ...(a.files ?? []),
    ...(a.evidence ?? []),
    ...(a.commits ?? []),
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
  ];
  return parts.join(" ").toLowerCase();
}

export function find(ledger: Ledger, query = "", options: FindOptions = {}): FindMatch[] {
  const tokens = (query || "")
    .split(/\s+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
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
