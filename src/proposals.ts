import * as fs from "node:fs";
import * as path from "node:path";

import { SIM_DIR } from "./config.js";
import { SimError } from "./core/errors.js";
import { readJson, writeJson } from "./core/fs.js";
import { COMMIT_SHA_RE } from "./core/git.js";
import { isPlainObject, isStrictInt } from "./core/utils.js";

export const PROPOSALS_FILE = "proposals.json";
export const PROPOSALS_VERSION = 1;
export const PROPOSE_ACTIONS = ["prepare", "status"] as const;
export type ProposeAction = (typeof PROPOSE_ACTIONS)[number];

export const MIN_PROPOSE_COUNT = 2;
export const MAX_PROPOSE_COUNT = 5;
export const DEFAULT_PROPOSE_COUNT = 3;

const BATCH_ID_RE = /^\s*[Bb]\s*(\d+)\s*$/;

export interface ProposalSlot {
  index: number;
  branch: string;
  worktree: string;
}

export interface ProposalBatch {
  id: string;
  base_commit: string;
  created_at: string;
  goal: string;
  baseline?: string;
  eval_cmd?: string;
  setup_cmd?: string;
  slots: ProposalSlot[];
}

export interface ProposalStore {
  version: number;
  next_id: number;
  batches: ProposalBatch[];
}

export function proposalsPath(root: string): string {
  return path.join(root, SIM_DIR, PROPOSALS_FILE);
}

export function isBatchId(text: unknown): boolean {
  const m = BATCH_ID_RE.exec(String(text));
  const num = m ? Number(m[1]) : 0;
  return Boolean(m && Number.isInteger(num) && num > 0);
}

export function canonicalBatchId(text: unknown): string {
  const m = BATCH_ID_RE.exec(String(text));
  const num = m ? Number(m[1]) : 0;
  if (!m || !Number.isInteger(num) || num <= 0) {
    throw new SimError(`invalid batch id ${JSON.stringify(text)} (expected B<number>)`);
  }
  return `B${num}`;
}

export function batchIdNum(bid: string): number {
  const m = BATCH_ID_RE.exec(bid);
  return m ? Number(m[1]) : 0;
}

export function sanitizeDirSegment(raw?: string, fallback = "repo"): string {
  const cleaned = (raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  return cleaned || fallback;
}

export function newProposalStore(): ProposalStore {
  return {
    version: PROPOSALS_VERSION,
    next_id: 1,
    batches: [],
  };
}

export function normalizeProposalStore(data: unknown): ProposalStore {
  if (!isPlainObject(data)) {
    throw new SimError("proposals.json must contain a JSON object");
  }
  const version = data.version === undefined ? PROPOSALS_VERSION : data.version;
  if (!isStrictInt(version) || version < 1 || version > PROPOSALS_VERSION) {
    throw new SimError(
      `proposals.json version ${JSON.stringify(version)} is unsupported (expected 1..${PROPOSALS_VERSION})`,
    );
  }
  const rawBatches = data.batches === undefined ? [] : data.batches;
  if (!Array.isArray(rawBatches)) {
    throw new SimError("proposals.json 'batches' must be a list");
  }

  const batches: ProposalBatch[] = [];
  for (const raw of rawBatches) {
    if (!isPlainObject(raw) || raw.id === undefined) {
      throw new SimError("every proposal batch needs an 'id'");
    }
    const id = canonicalBatchId(raw.id);
    const baseCommit = typeof raw.base_commit === "string" ? raw.base_commit.trim() : "";
    if (!COMMIT_SHA_RE.test(baseCommit)) {
      throw new SimError(`${id}: 'base_commit' must be a valid hex commit hash, got ${JSON.stringify(raw.base_commit)}`);
    }
    if (!Array.isArray(raw.slots)) {
      throw new SimError(`${id}: 'slots' must be a list`);
    }
    const slots: ProposalSlot[] = [];
    for (const rawSlot of raw.slots) {
      if (!isPlainObject(rawSlot)) {
        throw new SimError(`${id}: each slot must be an object`);
      }
      if (!isStrictInt(rawSlot.index) || rawSlot.index <= 0) {
        throw new SimError(`${id}: slot 'index' must be a positive integer`);
      }
      const branch = typeof rawSlot.branch === "string" ? rawSlot.branch.trim() : "";
      const worktree = typeof rawSlot.worktree === "string" ? rawSlot.worktree.trim() : "";
      if (!branch || !worktree) {
        throw new SimError(`${id}: slot ${rawSlot.index} requires non-empty 'branch' and 'worktree'`);
      }
      slots.push({ index: rawSlot.index, branch, worktree });
    }

    const goal = typeof raw.goal === "string" ? raw.goal.trim() : "";
    const batch: ProposalBatch = {
      id,
      base_commit: baseCommit.toLowerCase(),
      created_at: typeof raw.created_at === "string" ? raw.created_at : "",
      goal,
      ...(typeof raw.baseline === "string" && raw.baseline.trim() ? { baseline: raw.baseline.trim() } : {}),
      ...(typeof raw.eval_cmd === "string" && raw.eval_cmd.trim() ? { eval_cmd: raw.eval_cmd.trim() } : {}),
      ...(typeof raw.setup_cmd === "string" && raw.setup_cmd.trim() ? { setup_cmd: raw.setup_cmd.trim() } : {}),
      slots,
    };
    batches.push(batch);
  }

  const ids = batches.map((b) => b.id);
  if (ids.length !== new Set(ids).size) {
    throw new SimError("proposals.json contains duplicate batch ids");
  }
  const used = ids.map(batchIdNum);
  const nxt = isStrictInt(data.next_id) ? data.next_id : 1;
  return {
    version: PROPOSALS_VERSION,
    next_id: Math.max(nxt, 1, ...used.map((u) => u + 1)),
    batches,
  };
}

export function loadProposalStore(root: string): ProposalStore {
  const pp = proposalsPath(root);
  if (!fs.existsSync(pp)) {
    return newProposalStore();
  }
  return normalizeProposalStore(readJson(pp));
}

export function saveProposalStore(root: string, store: ProposalStore): void {
  const pp = proposalsPath(root);
  if (store.batches.length === 0) {
    try {
      fs.unlinkSync(pp);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }
    return;
  }
  writeJson(pp, store);
}

export function getProposalBatch(store: ProposalStore, bid: unknown): ProposalBatch {
  const id = canonicalBatchId(bid);
  const found = store.batches.find((b) => b.id === id);
  if (!found) {
    throw new SimError(`unknown proposal batch ${id}`);
  }
  return found;
}

export function resolveProposalBatch(store: ProposalStore, bid?: unknown): ProposalBatch {
  if (bid !== undefined && String(bid).trim() !== "") {
    return getProposalBatch(store, bid);
  }
  if (store.batches.length === 0) {
    throw new SimError("no active proposal batches");
  }
  if (store.batches.length === 1) {
    return store.batches[0];
  }
  const ids = [...store.batches].sort((a, b) => batchIdNum(a.id) - batchIdNum(b.id)).map((b) => b.id);
  throw new SimError(`multiple active proposal batches (${ids.join(", ")}); pass 'batch_id'`);
}

export function removeProposalBatch(store: ProposalStore, bid: unknown): ProposalBatch {
  const id = canonicalBatchId(bid);
  const idx = store.batches.findIndex((b) => b.id === id);
  if (idx === -1) {
    throw new SimError(`unknown proposal batch ${id}`);
  }
  const [removed] = store.batches.splice(idx, 1);
  return removed;
}
