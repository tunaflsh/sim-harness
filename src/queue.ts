import * as fs from "node:fs";
import * as path from "node:path";

import { SIM_DIR } from "./config.js";
import { SimError } from "./core/errors.js";
import { readJson, writeJson } from "./core/fs.js";
import { COMMIT_SHA_RE, normalizeCommitShas } from "./core/git.js";
import { brief, cleanList, cleanPaths, isPlainObject, isStrictInt, nowIso, oneLine } from "./core/utils.js";
import { type PendingGitOp } from "./git/types.js";
import { collectFieldLengthWarnings } from "./ledger/ops.js";
import { canonicalId, normalizeName } from "./ledger/store.js";
import { BRIEFING_FIELD_LIMIT, isVerdict, VERDICT_MARK, VERDICTS, type Verdict } from "./ledger/types.js";

export const QUEUE_FILE = "queue.json";
export const QUEUE_VERSION = 1;
export const PENDING_QUEUE_HEADING = "### Pending Queue";

const QUEUE_ID_RE = /^\s*[Qq]\s*(\d+)\s*$/;

export interface QueueItem {
  id: string;
  problem_id?: string;
  name?: string;
  what: string;
  predicted?: string;
  observed?: string;
  verdict?: Verdict;
  reverted?: boolean;
  files: string[];
  evidence: string[];
  commits?: string[];
  tags: string[];
  timestamp: string;
  worktree?: string;
  branch?: string;
  base_commit?: string;
  tip_commit?: string;
  pending_git_op?: PendingGitOp;
}

export interface Queue {
  version: number;
  next_id: number;
  items: QueueItem[];
}

export interface EnqueueInput {
  pid?: string;
  name?: string;
  what: string;
  predicted?: string;
  observed?: string;
  verdict?: string;
  reverted?: boolean;
  files?: string[];
  evidence?: string[];
  commits?: string[];
  tags?: string[];
  timestamp?: string;
  now?: string;
  worktree?: string;
  branch?: string;
  base_commit?: string;
  tip_commit?: string;
  pending_git_op?: PendingGitOp;
}

export interface EnqueueResult {
  item: QueueItem;
  warnings: string[];
}

export function queuePath(root: string): string {
  return path.join(root, SIM_DIR, QUEUE_FILE);
}

export function isQueueId(text: unknown): boolean {
  const m = QUEUE_ID_RE.exec(String(text));
  const num = m ? Number(m[1]) : 0;
  return Boolean(m && Number.isInteger(num) && num > 0);
}

export function canonicalQueueId(text: unknown): string {
  const m = QUEUE_ID_RE.exec(String(text));
  const num = m ? Number(m[1]) : 0;
  if (!m || !Number.isInteger(num) || num <= 0) {
    throw new SimError(`invalid queue id ${JSON.stringify(text)} (expected Q<number>)`);
  }
  return `Q${num}`;
}

export function queueIdNum(qid: string): number {
  const m = QUEUE_ID_RE.exec(qid);
  return m ? Number(m[1]) : 0;
}

export function newQueue(): Queue {
  return {
    version: QUEUE_VERSION,
    next_id: 1,
    items: [],
  };
}

export function normalizeQueue(data: unknown): Queue {
  if (!isPlainObject(data)) {
    throw new SimError("queue.json must contain a JSON object");
  }
  const version = data.version === undefined ? QUEUE_VERSION : data.version;
  if (!isStrictInt(version) || version < 1 || version > QUEUE_VERSION) {
    throw new SimError(`queue.json version ${JSON.stringify(version)} is unsupported (expected 1..${QUEUE_VERSION})`);
  }
  const rawItems = data.items === undefined ? [] : data.items;
  if (!Array.isArray(rawItems)) {
    throw new SimError("queue.json 'items' must be a list");
  }

  const items: QueueItem[] = [];
  for (const raw of rawItems) {
    if (!isPlainObject(raw) || raw.id === undefined) {
      throw new SimError("every queued item needs an 'id'");
    }
    const id = canonicalQueueId(raw.id);
    const item: QueueItem = {
      id,
      what: typeof raw.what === "string" ? raw.what : "",
      files: Array.isArray(raw.files) ? raw.files.map((f) => String(f)) : [],
      evidence: Array.isArray(raw.evidence) ? raw.evidence.map((e) => String(e)) : [],
      tags: Array.isArray(raw.tags) ? raw.tags.map((t) => String(t)) : [],
      timestamp: typeof raw.timestamp === "string" ? raw.timestamp : "",
    };
    if (typeof raw.problem_id === "string" && raw.problem_id.trim()) {
      item.problem_id = canonicalId(raw.problem_id);
    }
    if (typeof raw.name === "string" && raw.name.trim()) {
      item.name = oneLine(raw.name);
    }
    if (typeof raw.predicted === "string" && raw.predicted.trim()) {
      item.predicted = raw.predicted.trim();
    }
    if (typeof raw.observed === "string" && raw.observed.trim()) {
      item.observed = raw.observed.trim();
    }
    if (raw.verdict !== undefined && raw.verdict !== null && raw.verdict !== "") {
      if (!isVerdict(raw.verdict)) {
        throw new SimError(`${id}: 'verdict' must be one of ${VERDICTS.join(", ")}`);
      }
      item.verdict = raw.verdict;
    }
    if (typeof raw.reverted === "boolean") {
      item.reverted = raw.reverted;
    }
    if (Array.isArray(raw.commits)) {
      const commits = normalizeCommitShas(raw.commits, `${id} 'commits'`);
      if (commits.length > 0) {
        item.commits = commits;
      }
    }
    if (typeof raw.worktree === "string" && raw.worktree.trim()) {
      item.worktree = raw.worktree.trim();
    }
    if (typeof raw.branch === "string" && raw.branch.trim()) {
      item.branch = raw.branch.trim();
    }
    if (typeof raw.base_commit === "string" && raw.base_commit.trim()) {
      const sha = raw.base_commit.trim();
      if (!COMMIT_SHA_RE.test(sha)) {
        throw new SimError(`${id}: 'base_commit' must be a valid hex commit hash, got ${JSON.stringify(raw.base_commit)}`);
      }
      item.base_commit = sha.toLowerCase();
    }
    if (typeof raw.tip_commit === "string" && raw.tip_commit.trim()) {
      const sha = raw.tip_commit.trim();
      if (!COMMIT_SHA_RE.test(sha)) {
        throw new SimError(`${id}: 'tip_commit' must be a valid hex commit hash, got ${JSON.stringify(raw.tip_commit)}`);
      }
      item.tip_commit = sha.toLowerCase();
    }
    if (isPlainObject(raw.pending_git_op)) {
      const op = raw.pending_git_op;
      if (
        (op.kind === "cherry-pick" || op.kind === "rebase" || op.kind === "revert") &&
        typeof op.target_dir === "string" &&
        typeof op.head_before === "string" &&
        typeof op.tip_commit === "string" &&
        typeof op.dismiss === "boolean"
      ) {
        item.pending_git_op = {
          kind: op.kind,
          target_dir: op.target_dir,
          head_before: op.head_before,
          ...(typeof op.base_commit === "string" ? { base_commit: op.base_commit } : {}),
          tip_commit: op.tip_commit,
          ...(Array.isArray(op.dropped_commits) ? { dropped_commits: op.dropped_commits.map((s) => String(s)) } : {}),
          ...(Array.isArray(op.old_after) ? { old_after: op.old_after.map((s) => String(s)) } : {}),
          dismiss: op.dismiss,
          ...(isPlainObject(op.overrides) ? { overrides: op.overrides as PendingGitOp["overrides"] } : {}),
        };
      }
    }
    items.push(item);
  }

  const ids = items.map((x) => x.id);
  if (ids.length !== new Set(ids).size) {
    throw new SimError("queue.json contains duplicate queue ids");
  }
  const used = ids.map(queueIdNum);
  const nxt = isStrictInt(data.next_id) ? data.next_id : 1;
  return {
    version: QUEUE_VERSION,
    next_id: Math.max(nxt, 1, ...used.map((u) => u + 1)),
    items,
  };
}

export function loadQueue(root: string): Queue {
  const qp = queuePath(root);
  if (!fs.existsSync(qp)) {
    return newQueue();
  }
  return normalizeQueue(readJson(qp));
}

function serializeQueueItem(item: QueueItem): Record<string, unknown> {
  return {
    id: item.id,
    ...(item.problem_id ? { problem_id: item.problem_id } : {}),
    ...(item.name ? { name: item.name } : {}),
    what: item.what,
    ...(item.predicted ? { predicted: item.predicted } : {}),
    ...(item.observed ? { observed: item.observed } : {}),
    ...(item.verdict ? { verdict: item.verdict } : {}),
    ...(item.reverted !== undefined ? { reverted: item.reverted } : {}),
    ...(item.files.length > 0 ? { files: item.files } : {}),
    ...(item.evidence.length > 0 ? { evidence: item.evidence } : {}),
    ...(item.commits && item.commits.length > 0 ? { commits: item.commits } : {}),
    ...(item.tags.length > 0 ? { tags: item.tags } : {}),
    timestamp: item.timestamp,
    ...(item.worktree ? { worktree: item.worktree } : {}),
    ...(item.branch ? { branch: item.branch } : {}),
    ...(item.base_commit ? { base_commit: item.base_commit } : {}),
    ...(item.tip_commit ? { tip_commit: item.tip_commit } : {}),
    ...(item.pending_git_op ? { pending_git_op: item.pending_git_op } : {}),
  };
}

export function saveQueue(root: string, queue: Queue): void {
  const qp = queuePath(root);
  if (queue.items.length === 0) {
    try {
      fs.unlinkSync(qp);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }
    return;
  }
  writeJson(qp, {
    version: queue.version,
    next_id: queue.next_id,
    items: queue.items.map(serializeQueueItem),
  });
}

export function getQueueItem(queue: Queue, qid: unknown): QueueItem {
  const id = canonicalQueueId(qid);
  const found = queue.items.find((x) => x.id === id);
  if (!found) {
    throw new SimError(`unknown queued entry ${id}`);
  }
  return found;
}

export function removeQueueItem(queue: Queue, qid: unknown): QueueItem {
  const id = canonicalQueueId(qid);
  const idx = queue.items.findIndex((x) => x.id === id);
  if (idx === -1) {
    throw new SimError(`unknown queued entry ${id}`);
  }
  const [removed] = queue.items.splice(idx, 1);
  return removed;
}

export function applyQueueRemap(
  queue: Queue,
  remapped?: Map<string, { base_commit?: string; tip_commit?: string }>,
): void {
  if (!remapped || remapped.size === 0) return;
  for (const item of queue.items) {
    const upd = remapped.get(item.id);
    if (!upd) continue;
    if (upd.base_commit !== undefined) item.base_commit = upd.base_commit;
    if (upd.tip_commit !== undefined) item.tip_commit = upd.tip_commit;
  }
}

export function enqueueAttempt(queue: Queue, input: EnqueueInput): EnqueueResult {
  const hasPid = input.pid !== undefined && input.pid.trim() !== "";
  const hasName = input.name !== undefined && input.name.trim() !== "";
  if (hasPid && hasName) {
    throw new SimError("pass either 'id' or 'name', not both");
  }
  if (!hasPid && !hasName) {
    throw new SimError("one of 'id' or 'name' is required");
  }

  let problemId: string | undefined;
  let name: string | undefined;
  if (hasPid) {
    problemId = canonicalId(input.pid);
  } else {
    name = oneLine(input.name!);
    if (!normalizeName(name)) {
      throw new SimError("'name' must contain at least one letter or digit");
    }
  }

  const what = (input.what ?? "").trim();
  if (!what) {
    throw new SimError("'what' is required and must be non-empty");
  }

  const predicted = (input.predicted ?? "").trim();
  const observed = (input.observed ?? "").trim();
  let verdict: Verdict | undefined;
  if (input.verdict !== undefined && input.verdict !== "") {
    if (!isVerdict(input.verdict)) {
      throw new SimError(`verdict must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(input.verdict)}`);
    }
    verdict = input.verdict;
  }

  let ts = input.now || nowIso();
  if (input.timestamp !== undefined && input.timestamp.trim() !== "") {
    const rawTs = input.timestamp.trim();
    if (Number.isNaN(Date.parse(rawTs))) {
      throw new SimError(`'timestamp' must be a valid ISO timestamp, got ${JSON.stringify(input.timestamp)}`);
    }
    ts = rawTs;
  }

  const warnings = collectFieldLengthWarnings([
    ["what", what],
    ...(predicted ? ([["predicted", predicted]] as Array<[string, string]>) : []),
    ...(observed ? ([["observed", observed]] as Array<[string, string]>) : []),
  ]);

  const worktree = (input.worktree ?? "").trim();
  const branch = (input.branch ?? "").trim();
  const baseCommit = (input.base_commit ?? "").trim();
  const tipCommit = (input.tip_commit ?? "").trim();
  if (baseCommit && !COMMIT_SHA_RE.test(baseCommit)) {
    throw new SimError(`'base_commit' must be a valid hex commit hash, got ${JSON.stringify(input.base_commit)}`);
  }
  if (tipCommit && !COMMIT_SHA_RE.test(tipCommit)) {
    throw new SimError(`'tip_commit' must be a valid hex commit hash, got ${JSON.stringify(input.tip_commit)}`);
  }

  const commits = normalizeCommitShas(input.commits, "commits");

  const id = `Q${queue.next_id}`;
  queue.next_id += 1;

  const item: QueueItem = {
    id,
    ...(problemId ? { problem_id: problemId } : {}),
    ...(name ? { name } : {}),
    what,
    ...(predicted ? { predicted } : {}),
    ...(observed ? { observed } : {}),
    ...(verdict ? { verdict } : {}),
    ...(input.reverted !== undefined ? { reverted: Boolean(input.reverted) } : {}),
    files: cleanPaths(input.files),
    evidence: cleanPaths(input.evidence),
    ...(commits.length > 0 ? { commits } : {}),
    tags: cleanList(input.tags),
    timestamp: ts,
    ...(worktree ? { worktree } : {}),
    ...(branch ? { branch } : {}),
    ...(baseCommit ? { base_commit: baseCommit.toLowerCase() } : {}),
    ...(tipCommit ? { tip_commit: tipCommit.toLowerCase() } : {}),
  };
  queue.items.push(item);
  return { item, warnings };
}

function formatCommitRange(item: QueueItem): string {
  if (item.base_commit && item.tip_commit) {
    return `${item.base_commit.slice(0, 7)}..${item.tip_commit.slice(0, 7)}`;
  }
  if (item.tip_commit) {
    return item.tip_commit.slice(0, 7);
  }
  if (item.base_commit) {
    return `${item.base_commit.slice(0, 7)}..`;
  }
  return "";
}

export function renderQueueSummary(queue: Queue): string[] {
  if (queue.items.length === 0) return [];
  const lines = [PENDING_QUEUE_HEADING];
  const sorted = [...queue.items].sort((a, b) => queueIdNum(a.id) - queueIdNum(b.id));
  for (const item of sorted) {
    const target = item.problem_id ? `-> ${item.problem_id}` : `new: ${brief(item.name ?? "", BRIEFING_FIELD_LIMIT)}`;
    const state = item.verdict ? `${VERDICT_MARK[item.verdict]} ${item.verdict}` : "awaiting feedback";
    const flags = item.reverted ? " (reverted)" : "";
    const detail = item.observed
      ? ` | observed: ${brief(item.observed, BRIEFING_FIELD_LIMIT)}`
      : item.predicted
        ? ` | predicted: ${brief(item.predicted, BRIEFING_FIELD_LIMIT)}`
        : "";
    const range = formatCommitRange(item);
    const commitPreview =
      !range && item.commits && item.commits.length > 0
        ? item.commits
            .slice(0, 3)
            .map((c) => `@${c.slice(0, 7)}`)
            .join(", ") + (item.commits.length > 3 ? `, +${item.commits.length - 3} more` : "")
        : "";
    const gitBits = [item.branch ? brief(item.branch, 60) : "", range || commitPreview].filter(Boolean).join(" ");
    const gitSuffix = gitBits ? ` | git: ${gitBits}` : "";
    const conflictSuffix = item.pending_git_op ? ` | conflict pending: ${item.pending_git_op.kind}` : "";
    lines.push(
      `- **${item.id}** [${target} | ${state}${flags}]: ${brief(item.what, BRIEFING_FIELD_LIMIT)}${detail}${gitSuffix}${conflictSuffix}`,
    );
  }
  return lines;
}

export function renderQueueShow(item: QueueItem): string {
  const target = item.problem_id ? `-> ${item.problem_id}` : item.name ?? "(unnamed)";
  const state = item.verdict ? item.verdict : "awaiting feedback";
  const flags = item.reverted ? " (reverted)" : "";
  const lines = [`${item.id} [queued | ${state}${flags}] ${target}`];
  if (item.tags.length > 0) {
    lines.push(`tags: ${item.tags.join(", ")}`);
  }
  lines.push(`queued: ${item.timestamp || ""}`.trimEnd());
  const gitParts: string[] = [];
  if (item.branch) gitParts.push(`branch=${item.branch}`);
  if (item.base_commit) gitParts.push(`base=${item.base_commit}`);
  if (item.tip_commit) gitParts.push(`tip=${item.tip_commit}`);
  if (gitParts.length > 0) {
    lines.push(`git: ${gitParts.join(" ")}`);
  }
  if (item.worktree) {
    lines.push(`worktree: ${item.worktree}`);
  }
  if (item.pending_git_op) {
    lines.push(
      `pending_git_op: ${item.pending_git_op.kind} — resolve conflicts, run git add, then promote ${item.id} --continue`,
    );
  }
  lines.push(`what: ${item.what}`);
  if (item.predicted) {
    lines.push(`predicted: ${item.predicted}`);
  }
  if (item.observed) {
    lines.push(`observed: ${item.observed}`);
  }
  if (item.files.length > 0) {
    lines.push(`files: ${item.files.join(", ")}`);
  }
  if (item.evidence.length > 0) {
    lines.push(`evidence: ${item.evidence.join(", ")}`);
  }
  if (item.commits && item.commits.length > 0) {
    lines.push(`commits: ${item.commits.join(", ")}`);
  }
  return lines.join("\n") + "\n";
}
