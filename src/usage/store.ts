import * as fs from "node:fs";
import * as path from "node:path";

import { isInitialized, loadConfig, lockPath, SIM_DIR } from "../config.js";
import { atomicWrite, fileSize, realpathSafe } from "../core/fs.js";
import { isPlainObject, nowIso, oneLine } from "../core/utils.js";
import { configureVcs, gitExcludePath } from "../sync/vcs.js";
import {
  USAGE_CHANNELS,
  USAGE_ERROR_MAX_CHARS,
  USAGE_FILE,
  USAGE_MAX_IDS_PER_EVENT,
  USAGE_QUERY_MAX_CHARS,
  USAGE_ROTATE_KEEP_BYTES,
  USAGE_ROTATE_MAX_BYTES,
  USAGE_TOOL_NAMES,
  type SummaryRenderMode,
  type UsageChannel,
  type UsageEvent,
  type UsageEventMeta,
  type UsageToolName,
} from "./types.js";

const VALID_CHANNELS = new Set<string>(USAGE_CHANNELS);
const VALID_TOOLS = new Set<string>(USAGE_TOOL_NAMES);
const VALID_SUMMARY_MODES = new Set<string>(["expanded", "index", "empty"]);

interface ExcludeCacheEntry {
  excludePath: string;
  mtimeMs: number;
  size: number;
}

const excludeCache = new Map<string, ExcludeCacheEntry>();

export function clearUsageExcludeCache(): void {
  excludeCache.clear();
}

export function usagePath(simRoot: string): string {
  return path.join(simRoot, SIM_DIR, USAGE_FILE);
}

export function isUsageToolName(value: string): value is UsageToolName {
  return VALID_TOOLS.has(value);
}

function truncateText(raw: string, limit: number): string {
  const cleaned = oneLine(raw);
  if (cleaned.length <= limit) return cleaned;
  return cleaned.slice(0, limit - 1).trimEnd() + "…";
}

function cleanStringList(values: string[] | undefined, maxItems: number): string[] | undefined {
  if (!values || values.length === 0) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const trimmed = String(raw).trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out.length > 0 ? out : undefined;
}

export function extractErrorInfo(err: unknown): { error_code: string; error: string } {
  if (err instanceof Error) {
    return {
      error_code: err.name || "Error",
      error: truncateText(err.message || err.name || "error", USAGE_ERROR_MAX_CHARS),
    };
  }
  return {
    error_code: "Error",
    error: truncateText(String(err), USAGE_ERROR_MAX_CHARS),
  };
}

export function buildUsageEvent(params: {
  tool: UsageToolName;
  channel: UsageChannel;
  ok: boolean;
  durationMs: number;
  linkedWorktree?: boolean;
  errorCode?: string;
  error?: string;
  meta?: UsageEventMeta;
  ts?: string;
}): UsageEvent {
  const ev: UsageEvent = {
    ts: params.ts ?? nowIso(),
    tool: params.tool,
    channel: params.channel,
    ok: Boolean(params.ok),
    duration_ms: Math.max(0, Math.round(Number.isFinite(params.durationMs) ? params.durationMs : 0)),
  };

  if (params.linkedWorktree) {
    ev.linked_worktree = true;
  }
  if (params.errorCode) {
    ev.error_code = truncateText(params.errorCode, 64);
  }
  if (params.error) {
    ev.error = truncateText(params.error, USAGE_ERROR_MAX_CHARS);
  }

  const m = params.meta;
  if (m) {
    if (m.mode !== undefined) ev.mode = m.mode;
    if (typeof m.chars === "number" && Number.isFinite(m.chars)) ev.chars = Math.max(0, Math.round(m.chars));
    if (typeof m.budget === "number" && Number.isFinite(m.budget)) ev.budget = Math.max(0, Math.round(m.budget));
    const shown = cleanStringList(m.shown_ids, USAGE_MAX_IDS_PER_EVENT);
    if (shown) ev.shown_ids = shown;
    if (m.include_queue !== undefined) ev.include_queue = Boolean(m.include_queue);
    const tags = cleanStringList(m.tags, 32);
    if (tags) ev.tags = tags;

    if (m.find_mode !== undefined) ev.find_mode = m.find_mode;
    const lookupIds = cleanStringList(m.lookup_ids, USAGE_MAX_IDS_PER_EVENT);
    if (lookupIds) ev.lookup_ids = lookupIds;
    const matchedIds = cleanStringList(m.matched_ids, USAGE_MAX_IDS_PER_EVENT);
    if (matchedIds) ev.matched_ids = matchedIds;
    if (m.query !== undefined) {
      const q = truncateText(m.query, USAGE_QUERY_MAX_CHARS);
      if (q) ev.query = q;
    }
    if (typeof m.match_count === "number" && Number.isFinite(m.match_count)) {
      ev.match_count = Math.max(0, Math.round(m.match_count));
    }

    const problemIds = cleanStringList(m.problem_ids, USAGE_MAX_IDS_PER_EVENT);
    if (problemIds) ev.problem_ids = problemIds;
    if (m.outcome) ev.outcome = truncateText(m.outcome, 48);
    if (m.backfill !== undefined) ev.backfill = Boolean(m.backfill);
  }

  return ev;
}

/**
 * Ensure `.sim/usage.jsonl` is excluded in `.git/info/exclude` for tracked repos,
 * including pre-existing repos upgraded without re-running `sim init`.
 * Uses pure-fs checks with an mtime/size cache so hot paths never spawn `git`.
 */
export function ensureUsageExcluded(simRoot: string): void {
  const excludePath = gitExcludePath(simRoot, { useGitBinary: false });
  if (!excludePath) return;

  const rootKey = realpathSafe(simRoot);
  const usageExists = fs.existsSync(usagePath(simRoot));
  const cached = excludeCache.get(rootKey);

  if (usageExists && cached && cached.excludePath === excludePath) {
    try {
      const st = fs.statSync(excludePath);
      if (st.mtimeMs === cached.mtimeMs && st.size === cached.size) {
        return;
      }
    } catch {
      // Fall through and re-verify
    }
  }

  const cfg = loadConfig(simRoot);
  if (cfg.vcs_mode !== "tracked") {
    return;
  }

  configureVcs(simRoot, "tracked", { useGitBinary: false });

  try {
    const st = fs.statSync(excludePath);
    excludeCache.set(rootKey, { excludePath, mtimeMs: st.mtimeMs, size: st.size });
  } catch {
    excludeCache.delete(rootKey);
  }
}

function rotateUsageLog(simRoot: string, filePath: string, maxBytes: number, keepBytes: number): void {
  const lp = lockPath(simRoot);
  let fd: number | null = null;
  try {
    fd = fs.openSync(lp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o666);
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, purpose: "usage-rotate" }), "utf8");
    fs.closeSync(fd);
    fd = null;
  } catch {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    return;
  }

  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length <= maxBytes) {
      return;
    }
    const effectiveKeep = Math.max(1, Math.min(keepBytes, maxBytes));
    const startTarget = Math.max(0, buf.length - effectiveKeep);
    let keptBuf: Buffer;
    if (startTarget === 0) {
      keptBuf = buf;
    } else {
      const nlIdx = buf.indexOf(0x0a, startTarget);
      if (nlIdx !== -1 && nlIdx + 1 < buf.length) {
        keptBuf = buf.subarray(nlIdx + 1);
      } else {
        // Single trailing line exceeds keepBytes: keep that last complete line.
        const endPos = buf[buf.length - 1] === 0x0a ? buf.length - 2 : buf.length - 1;
        const prevNl = endPos >= 0 ? buf.lastIndexOf(0x0a, endPos) : -1;
        keptBuf = prevNl !== -1 ? buf.subarray(prevNl + 1) : buf;
      }
    }
    atomicWrite(filePath, keptBuf.toString("utf8"));
  } finally {
    try {
      fs.unlinkSync(lp);
    } catch {
      // ignore
    }
  }
}

export interface RecordUsageOptions {
  maxBytes?: number;
  keepBytes?: number;
}

/**
 * Append a single compact NDJSON event to `<simRoot>/.sim/usage.jsonl`.
 * Strictly best-effort and non-fatal: filesystem errors never disrupt SIM tools.
 */
export function recordUsageEvent(simRoot: string, event: UsageEvent, options: RecordUsageOptions = {}): void {
  try {
    if (!simRoot || !isInitialized(simRoot)) {
      return;
    }
    try {
      ensureUsageExcluded(simRoot);
    } catch {
      // Best-effort: still attempt writing usage log if .git/info/exclude is unwritable.
    }

    const filePath = usagePath(simRoot);
    const line = JSON.stringify(event) + "\n";
    fs.appendFileSync(filePath, line, "utf8");

    const maxBytes = options.maxBytes ?? USAGE_ROTATE_MAX_BYTES;
    const keepBytes = options.keepBytes ?? USAGE_ROTATE_KEEP_BYTES;
    const size = fileSize(filePath);
    if (size !== null && size > maxBytes) {
      rotateUsageLog(simRoot, filePath, maxBytes, keepBytes);
    }
  } catch {
    // Strictly best-effort and non-fatal.
  }
}

function parseUsageEvent(raw: unknown): UsageEvent | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.ts !== "string" || !raw.ts) return null;
  if (typeof raw.tool !== "string" || !VALID_TOOLS.has(raw.tool)) return null;
  if (typeof raw.channel !== "string" || !VALID_CHANNELS.has(raw.channel)) return null;
  if (typeof raw.ok !== "boolean") return null;
  if (typeof raw.duration_ms !== "number" || !Number.isFinite(raw.duration_ms)) return null;

  const ev: UsageEvent = {
    ts: raw.ts,
    tool: raw.tool as UsageToolName,
    channel: raw.channel as UsageChannel,
    ok: raw.ok,
    duration_ms: Math.max(0, raw.duration_ms),
  };

  if (typeof raw.linked_worktree === "boolean") ev.linked_worktree = raw.linked_worktree;
  if (typeof raw.error_code === "string") ev.error_code = raw.error_code;
  if (typeof raw.error === "string") ev.error = raw.error;

  if (typeof raw.mode === "string" && VALID_SUMMARY_MODES.has(raw.mode)) {
    ev.mode = raw.mode as SummaryRenderMode;
  }
  if (typeof raw.chars === "number" && Number.isFinite(raw.chars)) ev.chars = raw.chars;
  if (typeof raw.budget === "number" && Number.isFinite(raw.budget)) ev.budget = raw.budget;
  if (Array.isArray(raw.shown_ids) && raw.shown_ids.every((s) => typeof s === "string")) {
    ev.shown_ids = raw.shown_ids as string[];
  }
  if (typeof raw.include_queue === "boolean") ev.include_queue = raw.include_queue;
  if (Array.isArray(raw.tags) && raw.tags.every((s) => typeof s === "string")) {
    ev.tags = raw.tags as string[];
  }

  if (raw.find_mode === "id" || raw.find_mode === "search") ev.find_mode = raw.find_mode;
  if (Array.isArray(raw.lookup_ids) && raw.lookup_ids.every((s) => typeof s === "string")) {
    ev.lookup_ids = raw.lookup_ids as string[];
  }
  if (Array.isArray(raw.matched_ids) && raw.matched_ids.every((s) => typeof s === "string")) {
    ev.matched_ids = raw.matched_ids as string[];
  }
  if (typeof raw.query === "string") ev.query = raw.query;
  if (typeof raw.match_count === "number" && Number.isFinite(raw.match_count)) ev.match_count = raw.match_count;

  if (Array.isArray(raw.problem_ids) && raw.problem_ids.every((s) => typeof s === "string")) {
    ev.problem_ids = raw.problem_ids as string[];
  }
  if (typeof raw.outcome === "string") ev.outcome = raw.outcome;
  if (typeof raw.backfill === "boolean") ev.backfill = raw.backfill;

  return ev;
}

export interface ReadUsageOptions {
  days?: number;
  nowMs?: number;
}

export interface ReadUsageResult {
  events: UsageEvent[];
  malformedLines: number;
}

export function readUsageEvents(simRoot: string, options: ReadUsageOptions = {}): ReadUsageResult {
  const filePath = usagePath(simRoot);
  if (!fs.existsSync(filePath)) {
    return { events: [], malformedLines: 0 };
  }

  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, "utf8");
  } catch {
    return { events: [], malformedLines: 0 };
  }

  const cutoffMs =
    options.days !== undefined ? (options.nowMs ?? Date.now()) - options.days * 24 * 60 * 60 * 1000 : undefined;

  const events: UsageEvent[] = [];
  let malformedLines = 0;

  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      malformedLines += 1;
      continue;
    }
    const ev = parseUsageEvent(parsed);
    if (!ev) {
      malformedLines += 1;
      continue;
    }
    if (cutoffMs !== undefined) {
      const tsMs = Date.parse(ev.ts);
      if (Number.isNaN(tsMs) || tsMs < cutoffMs) {
        continue;
      }
    }
    events.push(ev);
  }

  return { events, malformedLines };
}

export function resetUsageLog(simRoot: string): { removed: boolean } {
  const filePath = usagePath(simRoot);
  if (!fs.existsSync(filePath)) {
    return { removed: false };
  }
  fs.rmSync(filePath, { force: true });
  return { removed: true };
}
