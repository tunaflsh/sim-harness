import * as fs from "node:fs";

import { loadConfig, withProjectLock } from "../config.js";
import { SimError } from "../core/errors.js";
import { runGitReadOnly } from "../core/git.js";
import { isStrictInt, nowIso } from "../core/utils.js";
import {
  findMatchingQueueItems,
  inspectProposalBatch,
  prepareProposalWorktrees,
  readCandidateDiffStat,
  removeProposalSlot,
  requirePrimaryGitWorktree,
  type ProposalBatchStatus,
} from "../git/propose.js";
import {
  batchIdNum,
  DEFAULT_PROPOSE_COUNT,
  getProposalBatch,
  loadProposalStore,
  MAX_PROPOSE_COUNT,
  MIN_PROPOSE_COUNT,
  removeProposalBatch,
  sanitizeProposalSlug,
  saveProposalStore,
  type ProposalBatch,
} from "../proposals.js";
import { loadQueue } from "../queue.js";
import { configureVcs } from "../sync/vcs.js";

export interface ExecuteProposePrepareOptions {
  simRoot: string;
  callingDir: string;
  count?: number;
  slug?: string;
  baseDir?: string;
  goal?: string;
  criteria?: string[];
  baseline?: string;
  evalCmd?: string;
  setupCmd?: string;
  now?: string;
}

export interface ProposePrepareResult {
  batch: ProposalBatch;
  text: string;
  json: { batch: ProposalBatch };
}

export interface ExecuteProposeStatusOptions {
  simRoot: string;
  batchId?: string;
}

export interface ProposeStatusResult {
  batches: ProposalBatchStatus[];
  text: string;
  json: { batches: ProposalBatchStatus[] };
}

export interface ExecuteProposeSelectOptions {
  simRoot: string;
  batchId?: string;
}

export interface ProposeSelectCandidate {
  id: string;
  slot: number;
  branch: string;
  worktree: string;
  base_commit?: string;
  tip_commit?: string;
  what: string;
  predicted?: string;
  files: string[];
  verdict?: string;
  ready: boolean;
  issues: string[];
  diff_stat: string;
}

export interface ProposeSelectUnqueuedSlot {
  index: number;
  branch: string;
  worktree: string;
  issues: string[];
}

export interface ProposeSelectBrief {
  batch_id: string;
  slug: string;
  base_commit: string;
  goal?: string;
  criteria?: string[];
  baseline?: string;
  eval_cmd?: string;
  candidates: ProposeSelectCandidate[];
  unqueued_slots: ProposeSelectUnqueuedSlot[];
}

export interface ProposeSelectResult {
  brief: ProposeSelectBrief;
  text: string;
  json: { brief: ProposeSelectBrief };
}

export interface ExecuteProposeCleanupOptions {
  simRoot: string;
  callingDir: string;
  batchId?: string;
  force?: boolean;
}

export interface ProposeCleanupBatchSummary {
  batch_id: string;
  removed_batch: boolean;
  cleaned_slots: number[];
  refused_slots: Array<{ index: number; branch: string; queue_ids: string[] }>;
  notes: string[];
}

export interface ProposeCleanupResult {
  batches: ProposeCleanupBatchSummary[];
  text: string;
  json: { batches: ProposeCleanupBatchSummary[] };
}

export function renderProposalDispatchPlan(batch: ProposalBatch): string {
  const lines: string[] = [
    `## Proposal Dispatch Plan (${batch.id})`,
    `- base_commit: ${batch.base_commit}`,
  ];
  if (batch.goal) {
    lines.push(`- goal: ${batch.goal}`);
  }
  if (batch.eval_cmd) {
    lines.push(`- eval_cmd: ${batch.eval_cmd}`);
  }
  if (batch.baseline) {
    lines.push(`- baseline: ${batch.baseline}`);
  }
  if (batch.setup_cmd) {
    lines.push(`- setup_cmd: ${batch.setup_cmd}`);
  }
  if (batch.criteria && batch.criteria.length > 0) {
    lines.push("", "### Locked Acceptance Criteria");
    for (const criterion of batch.criteria) {
      lines.push(`- ${criterion}`);
    }
  }
  lines.push("", "### Slots");
  for (const slot of batch.slots) {
    lines.push(`${slot.index}. \`${slot.branch}\` -> \`${slot.worktree}\``);
  }
  lines.push(
    "",
    "### Contract",
    "1. Verify a failing Mock E2E baseline on `base_commit` before dispatching workers.",
    "2. Assign each worker one slot, one distinct approach, and the locked acceptance criteria; workers edit only their assigned worktree.",
    "3. Keep dependencies isolated per worktree; never symlink `node_modules` across worktrees.",
    "4. Workers create linear non-merge commits, verify locally, and call `queue` omitting `observed` and `verdict`.",
    "5. Workers never call `promote`, `archive`, `consolidate`, or `propose`.",
    '6. Check readiness via `propose` with `action: "status"`, delegate unbiased selection via `/sim-select` to a fresh read-only Selector (which pulls `summary` and `propose` with `action: "select"` directly), land the winner via `promote` with self-contained `observed` (no transient `Q#` IDs), dismiss losers via `promote` with `dismiss: true`, and close the batch via `propose` with `action: "cleanup"`.',
  );
  return lines.join("\n") + "\n";
}

function formatSlotGitCell(slot: ProposalBatchStatus["slots"][number]): string {
  if (!slot.exists) {
    return slot.branch_exists ? "missing worktree (branch exists)" : "removed";
  }
  const parts: string[] = [slot.commits_ahead > 0 ? `+${slot.commits_ahead}` : "0 commits"];
  parts.push(slot.clean ? "clean" : "dirty");
  if (slot.has_merges) parts.push("merges");
  if (slot.symlinked_node_modules) parts.push("symlinked node_modules");
  return parts.join(", ");
}

function formatSlotStatusCell(slot: ProposalBatchStatus["slots"][number]): string {
  if (!slot.exists && !slot.branch_exists && slot.queue_ids.length === 0) {
    return "removed";
  }
  return slot.ready ? "ready" : slot.issues.join(", ");
}

export function renderProposalStatus(batches: ProposalBatchStatus[]): string {
  if (batches.length === 0) {
    return "No active proposal batches.\n";
  }
  const sections: string[] = [];
  for (const batch of batches) {
    const lines: string[] = [`## Proposal Batch ${batch.id} (base: ${batch.base_commit.slice(0, 7)})`];
    if (batch.eval_cmd) lines.push(`eval_cmd: ${batch.eval_cmd}`);
    if (batch.setup_cmd) lines.push(`setup_cmd: ${batch.setup_cmd}`);
    lines.push(
      "",
      "| Slot | Branch | Worktree | Git | Queue | Status |",
      "|---|---|---|---|---|---|",
    );
    for (const slot of batch.slots) {
      const queueCell = slot.queue_states.length > 0 ? slot.queue_states.join(", ") : "-";
      lines.push(
        `| ${slot.index} | ${slot.branch} | ${slot.worktree} | ${formatSlotGitCell(slot)} | ${queueCell} | ${formatSlotStatusCell(slot)} |`,
      );
    }
    sections.push(lines.join("\n"));
  }
  return sections.join("\n\n") + "\n";
}

export function renderProposalSelectBrief(brief: ProposeSelectBrief): string {
  const lines: string[] = [
    `## SIM Selector Brief (${brief.batch_id})`,
    `- base_commit: ${brief.base_commit}`,
  ];
  if (brief.goal) {
    lines.push(`- goal: ${brief.goal}`);
  }
  if (brief.eval_cmd) {
    lines.push(`- eval_cmd: ${brief.eval_cmd}`);
  }
  if (brief.baseline) {
    lines.push(`- baseline: ${brief.baseline}`);
  }
  if (brief.criteria && brief.criteria.length > 0) {
    lines.push("", "### Locked Acceptance Criteria");
    for (const criterion of brief.criteria) {
      lines.push(`- ${criterion}`);
    }
  }
  lines.push(
    "",
    "### Selector Protocol",
    "1. Call `summary` and inspect relevant prior `P#` problems via `find` before judging candidates.",
    "2. Inspect every candidate via `find` by `Q#`, review `git diff <base>..<tip>`, and verify against `eval_cmd` read-only.",
    "3. Stay strictly read-only: never edit files, commit, or run `promote`, `archive`, `consolidate`, `queue`, or `propose` write actions.",
    "4. Return a ranked comparison against the locked criteria, the winning `Q#` with final `verdict` and a 1–2 sentence self-contained `observed` outcome free of transient `Q#` IDs, and a `dismiss` or `falsified` disposition for each remaining candidate.",
    "",
    "### Candidates",
  );
  for (const cand of brief.candidates) {
    const range =
      cand.base_commit && cand.tip_commit
        ? `${cand.base_commit.slice(0, 7)}..${cand.tip_commit.slice(0, 7)}`
        : cand.tip_commit
          ? cand.tip_commit.slice(0, 7)
          : "-";
    const readiness = cand.ready ? "ready" : `issues: ${cand.issues.join(", ")}`;
    lines.push(
      `#### ${cand.id} (slot ${cand.slot} | ${readiness})`,
      `- branch: \`${cand.branch}\``,
      `- commits: \`${range}\``,
      `- worktree: \`${cand.worktree}\``,
      `- what: ${cand.what}`,
    );
    if (cand.predicted) {
      lines.push(`- predicted: ${cand.predicted}`);
    }
    if (cand.files.length > 0) {
      lines.push(`- files: ${cand.files.join(", ")}`);
    }
    if (cand.diff_stat) {
      lines.push("- diff_stat:", "```text", cand.diff_stat, "```");
    }
    lines.push("");
  }
  if (brief.unqueued_slots.length > 0) {
    lines.push("### Unqueued Slots");
    for (const slot of brief.unqueued_slots) {
      const detail = slot.issues.length > 0 ? slot.issues.join(", ") : "not queued";
      lines.push(`- slot ${slot.index} (\`${slot.branch}\`, \`${slot.worktree}\`): ${detail}`);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd() + "\n";
}

export async function executeProposePrepare(options: ExecuteProposePrepareOptions): Promise<ProposePrepareResult> {
  const count = options.count ?? DEFAULT_PROPOSE_COUNT;
  if (!isStrictInt(count) || count < MIN_PROPOSE_COUNT || count > MAX_PROPOSE_COUNT) {
    throw new SimError(`'count' must be an integer between ${MIN_PROPOSE_COUNT} and ${MAX_PROPOSE_COUNT}`);
  }
  const slug = sanitizeProposalSlug(options.slug);
  const goal = options.goal?.trim() || undefined;
  const criteria = (options.criteria ?? []).map((c) => c.trim()).filter(Boolean);
  const baseline = options.baseline?.trim() || undefined;
  const evalCmd = options.evalCmd?.trim() || undefined;
  const setupCmd = options.setupCmd?.trim() || undefined;

  return withProjectLock(options.simRoot, () => {
    const cfg = loadConfig(options.simRoot);
    const store = loadProposalStore(options.simRoot);
    const batchId = `B${store.next_id}`;

    const prep = prepareProposalWorktrees({
      simRoot: options.simRoot,
      callingDir: options.callingDir,
      batchId,
      slug,
      count,
      baseDir: options.baseDir,
      projectName: cfg.project,
    });

    const batch: ProposalBatch = {
      id: batchId,
      slug,
      base_commit: prep.baseCommit,
      created_at: options.now || nowIso(),
      ...(goal ? { goal } : {}),
      ...(criteria.length > 0 ? { criteria } : {}),
      ...(baseline ? { baseline } : {}),
      ...(evalCmd ? { eval_cmd: evalCmd } : {}),
      ...(setupCmd ? { setup_cmd: setupCmd } : {}),
      slots: prep.slots,
    };

    // Ensure .sim/proposals.json is excluded in tracked repos initialized before this field existed.
    configureVcs(options.simRoot, cfg.vcs_mode);

    store.next_id += 1;
    store.batches.push(batch);
    saveProposalStore(options.simRoot, store);

    return {
      batch,
      text: renderProposalDispatchPlan(batch),
      json: { batch },
    };
  });
}

export function executeProposeStatus(options: ExecuteProposeStatusOptions): ProposeStatusResult {
  loadConfig(options.simRoot);
  const store = loadProposalStore(options.simRoot);
  const queue = loadQueue(options.simRoot);

  const targets = options.batchId
    ? [getProposalBatch(store, options.batchId)]
    : [...store.batches].sort((a, b) => batchIdNum(a.id) - batchIdNum(b.id));

  const statuses = targets.map((batch) => inspectProposalBatch(options.simRoot, batch, queue.items));
  return {
    batches: statuses,
    text: renderProposalStatus(statuses),
    json: { batches: statuses },
  };
}

export function executeProposeSelect(options: ExecuteProposeSelectOptions): ProposeSelectResult {
  loadConfig(options.simRoot);
  const store = loadProposalStore(options.simRoot);
  const queue = loadQueue(options.simRoot);

  let batch: ProposalBatch;
  if (options.batchId) {
    batch = getProposalBatch(store, options.batchId);
  } else if (store.batches.length === 0) {
    throw new SimError("no active proposal batches to select from");
  } else if (store.batches.length === 1) {
    batch = store.batches[0];
  } else {
    const ids = [...store.batches]
      .sort((a, b) => batchIdNum(a.id) - batchIdNum(b.id))
      .map((b) => b.id);
    throw new SimError(`multiple active proposal batches (${ids.join(", ")}); pass 'batch_id'`);
  }

  const batchStatus = inspectProposalBatch(options.simRoot, batch, queue.items);
  const statusByIndex = new Map(batchStatus.slots.map((s) => [s.index, s]));

  const candidates: ProposeSelectCandidate[] = [];
  const unqueuedSlots: ProposeSelectUnqueuedSlot[] = [];

  for (const slot of batch.slots) {
    const matched = findMatchingQueueItems(slot, queue.items);
    const st = statusByIndex.get(slot.index);
    if (matched.length === 0) {
      unqueuedSlots.push({
        index: slot.index,
        branch: slot.branch,
        worktree: slot.worktree,
        issues: st?.issues ?? ["not queued"],
      });
      continue;
    }
    for (const item of matched) {
      const baseCommit = item.base_commit ?? batch.base_commit;
      const tipCommit = item.tip_commit ?? st?.head_commit;
      const diffStat = readCandidateDiffStat(options.simRoot, baseCommit, tipCommit);
      candidates.push({
        id: item.id,
        slot: slot.index,
        branch: item.branch ?? slot.branch,
        worktree: item.worktree ?? slot.worktree,
        ...(baseCommit ? { base_commit: baseCommit } : {}),
        ...(tipCommit ? { tip_commit: tipCommit } : {}),
        what: item.what,
        ...(item.predicted ? { predicted: item.predicted } : {}),
        files: item.files,
        ...(item.verdict ? { verdict: item.verdict } : {}),
        ready: st?.ready ?? false,
        issues: st?.issues ?? [],
        diff_stat: diffStat,
      });
    }
  }

  if (candidates.length === 0) {
    throw new SimError(
      `batch ${batch.id} has no queued candidates ready for selection; wait for workers to call 'queue' or inspect with 'propose' status`,
    );
  }

  const brief: ProposeSelectBrief = {
    batch_id: batch.id,
    slug: batch.slug,
    base_commit: batch.base_commit,
    ...(batch.goal ? { goal: batch.goal } : {}),
    ...(batch.criteria && batch.criteria.length > 0 ? { criteria: batch.criteria } : {}),
    ...(batch.baseline ? { baseline: batch.baseline } : {}),
    ...(batch.eval_cmd ? { eval_cmd: batch.eval_cmd } : {}),
    candidates,
    unqueued_slots: unqueuedSlots,
  };

  return {
    brief,
    text: renderProposalSelectBrief(brief),
    json: { brief },
  };
}

export async function executeProposeCleanup(options: ExecuteProposeCleanupOptions): Promise<ProposeCleanupResult> {
  const force = Boolean(options.force);
  return withProjectLock(options.simRoot, () => {
    loadConfig(options.simRoot);
    const { primaryTop, primaryBranch } = requirePrimaryGitWorktree(options.callingDir, "propose cleanup");
    const store = loadProposalStore(options.simRoot);
    const queue = loadQueue(options.simRoot);

    if (store.batches.length === 0) {
      if (options.batchId) {
        getProposalBatch(store, options.batchId);
      }
      return {
        batches: [],
        text: "No active proposal batches.\n",
        json: { batches: [] },
      };
    }

    const targets = options.batchId
      ? [getProposalBatch(store, options.batchId)]
      : [...store.batches].sort((a, b) => batchIdNum(a.id) - batchIdNum(b.id));

    const summaries: ProposeCleanupBatchSummary[] = [];

    for (const batch of targets) {
      const cleanedSlots: number[] = [];
      const refusedSlots: Array<{ index: number; branch: string; queue_ids: string[] }> = [];
      const notes: string[] = [];

      const slotMatches = batch.slots.map((slot) => ({
        slot,
        pendingIds: findMatchingQueueItems(slot, queue.items).map((q) => q.id),
      }));

      // When cleaning all finished batches (batchId omitted) without force, skip batches that still have pending Q#.
      if (!options.batchId && !force) {
        const pendingSlots = slotMatches.filter((m) => m.pendingIds.length > 0);
        if (pendingSlots.length > 0) {
          for (const m of pendingSlots) {
            refusedSlots.push({ index: m.slot.index, branch: m.slot.branch, queue_ids: m.pendingIds });
            notes.push(
              `kept slot ${m.slot.index} (${m.slot.branch}): referenced by pending ${m.pendingIds.join(", ")}; use \`promote\` with \`dismiss: true\` or pass \`force: true\``,
            );
          }
          summaries.push({
            batch_id: batch.id,
            removed_batch: false,
            cleaned_slots: cleanedSlots,
            refused_slots: refusedSlots,
            notes,
          });
          continue;
        }
      }

      for (const { slot, pendingIds } of slotMatches) {
        if (pendingIds.length > 0 && !force) {
          refusedSlots.push({ index: slot.index, branch: slot.branch, queue_ids: pendingIds });
          notes.push(
            `kept slot ${slot.index} (${slot.branch}): referenced by pending ${pendingIds.join(", ")}; use \`promote\` with \`dismiss: true\` or pass \`force: true\``,
          );
          continue;
        }
        const rm = removeProposalSlot(primaryTop, primaryBranch, slot);
        if (rm.removedWorktree || rm.removedBranch) {
          cleanedSlots.push(slot.index);
        }
        notes.push(...rm.notes);
      }

      const allSlotsGone = batch.slots.every((slot) => {
        const stillRefused = refusedSlots.some((r) => r.index === slot.index);
        if (stillRefused) return false;
        if (fs.existsSync(slot.worktree)) return false;
        const branchStillExists =
          Boolean(slot.branch) &&
          slot.branch !== primaryBranch &&
          runGitReadOnly(primaryTop, ["show-ref", "--verify", "--quiet", `refs/heads/${slot.branch}`]).ok;
        return !branchStillExists;
      });

      let removedBatch = false;
      if (allSlotsGone) {
        removeProposalBatch(store, batch.id);
        removedBatch = true;
        notes.push(`removed batch ${batch.id} from .sim/proposals.json`);
      }

      summaries.push({
        batch_id: batch.id,
        removed_batch: removedBatch,
        cleaned_slots: cleanedSlots,
        refused_slots: refusedSlots,
        notes,
      });
    }

    saveProposalStore(options.simRoot, store);

    if (options.batchId && summaries.length === 1) {
      const only = summaries[0];
      if (!only.removed_batch && only.cleaned_slots.length === 0 && only.refused_slots.length > 0) {
        const detail = only.refused_slots
          .map((r) => `slot ${r.index} (${r.branch}) -> ${r.queue_ids.join(", ")}`)
          .join("; ");
        throw new SimError(
          `cannot clean up ${only.batch_id}: pending queue entries still reference ${detail}. ` +
            `Use \`promote\` with \`dismiss: true\` to discard queued worktrees, or re-run \`propose\` cleanup with \`force: true\`.`,
        );
      }
    }

    const lines: string[] = [];
    for (const s of summaries) {
      const state = s.removed_batch
        ? "cleaned"
        : s.cleaned_slots.length > 0
          ? "partially cleaned (pending Q# remain)"
          : "kept (pending Q# remain)";
      lines.push(`${s.batch_id}: ${state}`);
      for (const n of s.notes) {
        lines.push(`  ${n}`);
      }
    }

    return {
      batches: summaries,
      text: lines.join("\n") + "\n",
      json: { batches: summaries },
    };
  });
}
