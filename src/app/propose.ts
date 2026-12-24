import { loadConfig, withProjectLock } from "../config.js";
import { SimError } from "../core/errors.js";
import { isStrictInt, nowIso } from "../core/utils.js";
import {
  findMatchingQueueItems,
  inspectProposalBatch,
  prepareProposalWorktrees,
  removeProposalSlot,
  requirePrimaryGitWorktree,
  resolveProposeParentDir,
  type ProposalBatchStatus,
} from "../git/propose.js";
import { logAttempt } from "../ledger/ops.js";
import { loadLedger, normalizeName } from "../ledger/store.js";
import { isVerdict, VERDICTS } from "../ledger/types.js";
import {
  batchIdNum,
  DEFAULT_PROPOSE_COUNT,
  getProposalBatch,
  loadProposalStore,
  MAX_PROPOSE_COUNT,
  MIN_PROPOSE_COUNT,
  removeProposalBatch,
  resolveProposalBatch,
  saveProposalStore,
  type ProposalBatch,
} from "../proposals.js";
import { canonicalQueueId, loadQueue, removeQueueItem, saveQueue, type QueueItem } from "../queue.js";
import { configureVcs } from "../sync/vcs.js";
import {
  buildLogInputFromQueueItem,
  executePromoteAccept,
  executePromoteDismiss,
  type PromoteMessageStyle,
  type PromoteQueueResult,
} from "./queue-promote.js";

export interface ExecuteProposePrepareOptions {
  simRoot: string;
  callingDir: string;
  goal: string;
  count?: number;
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

export interface SelectFalsifiedEntry {
  id: string;
  observed: string;
}

export interface ExecuteSelectOptions {
  simRoot: string;
  callingDir: string;
  batchId?: string;
  winner?: string;
  verdict?: string;
  observed?: string;
  problemId?: string;
  name?: string;
  dismissAll?: boolean;
  falsified?: SelectFalsifiedEntry[];
  style?: PromoteMessageStyle;
}

export interface SelectResult {
  batch_id: string;
  promoted?: PromoteQueueResult;
  falsified: PromoteQueueResult[];
  dismissed: PromoteQueueResult[];
  cleaned_orphan_slots: number[];
  notes: string[];
  text: string;
  json: {
    batch_id: string;
    winner?: string;
    promoted_problem_id?: string;
    falsified: string[];
    dismissed: string[];
    cleaned_orphan_slots: number[];
    notes: string[];
  };
}

export function renderProposalDispatchPlan(batch: ProposalBatch): string {
  const lines: string[] = [
    `## Proposal Dispatch Plan (${batch.id})`,
    `- base_commit: ${batch.base_commit}`,
    `- goal: ${batch.goal}`,
  ];
  if (batch.eval_cmd) {
    lines.push(`- eval_cmd: ${batch.eval_cmd}`);
  }
  if (batch.baseline) {
    lines.push(`- baseline: ${batch.baseline}`);
  }
  if (batch.setup_cmd) {
    lines.push(`- setup_cmd: ${batch.setup_cmd}`);
  }
  lines.push("", "### Slots");
  for (const slot of batch.slots) {
    lines.push(`${slot.index}. \`${slot.branch}\` -> \`${slot.worktree}\``);
  }
  lines.push(
    "",
    "### Contract",
    "1. Establish a reproducible baseline (benchmark score or failing check) on `base_commit` before dispatching workers.",
    "2. Assign each worker one slot, one distinct approach, and the locked `goal` + `eval_cmd`; workers edit only their assigned worktree.",
    "3. Keep dependencies isolated per worktree; never symlink `node_modules` across worktrees.",
    "4. Workers create linear non-merge commits, verify locally, and call `record` with the shared `P#` `id` or a problem-level `name` (omitting `promote`, `observed`, and `verdict`).",
    "5. Workers never pass `promote: true` or `dismiss: true` on `record` or `check_tools`, and never call `select`, `archive`, `consolidate`, or `propose`.",
    "6. Delegate unbiased selection via `/sim-select`: the Selector pulls `summary` and `propose` with `status: true`, inspects diffs and `eval_cmd`, and calls `select` to land one winner (or `dismiss_all: true`) and clean up automatically.",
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
    if (batch.goal) lines.push(`- goal: ${batch.goal}`);
    if (batch.eval_cmd) lines.push(`- eval_cmd: ${batch.eval_cmd}`);
    if (batch.baseline) lines.push(`- baseline: ${batch.baseline}`);
    if (batch.setup_cmd) lines.push(`- setup_cmd: ${batch.setup_cmd}`);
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

    const queuedEntries = batch.slots.flatMap((slot) =>
      slot.candidates.map((cand) => ({ slot, cand })),
    );
    if (queuedEntries.length > 0) {
      lines.push("", "### Candidates");
      for (const { slot, cand } of queuedEntries) {
        const range =
          cand.base_commit && cand.tip_commit
            ? `${cand.base_commit.slice(0, 7)}..${cand.tip_commit.slice(0, 7)}`
            : cand.tip_commit
              ? cand.tip_commit.slice(0, 7)
              : "-";
        const state = slot.ready ? "ready" : `issues: ${slot.issues.join(", ")}`;
        lines.push(
          `#### ${cand.id} (slot ${slot.index} | ${state})`,
          `- branch: \`${slot.branch}\` (\`${range}\`)`,
          `- worktree: \`${slot.worktree}\``,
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
      }
    }
    sections.push(lines.join("\n"));
  }
  return sections.join("\n\n") + "\n";
}

export async function executeProposePrepare(options: ExecuteProposePrepareOptions): Promise<ProposePrepareResult> {
  const goal = (options.goal ?? "").trim();
  if (!goal) {
    throw new SimError("'goal' is required for 'propose prepare'");
  }
  const count = options.count ?? DEFAULT_PROPOSE_COUNT;
  if (!isStrictInt(count) || count < MIN_PROPOSE_COUNT || count > MAX_PROPOSE_COUNT) {
    throw new SimError(`'count' must be an integer between ${MIN_PROPOSE_COUNT} and ${MAX_PROPOSE_COUNT}`);
  }
  const baseline = options.baseline?.trim() || undefined;
  const evalCmd = options.evalCmd?.trim() || undefined;
  const setupCmd = options.setupCmd?.trim() || undefined;

  return withProjectLock(options.simRoot, () => {
    const cfg = loadConfig(options.simRoot);
    const { primaryTop, primaryBranch } = requirePrimaryGitWorktree(options.callingDir, "propose prepare");
    const parentDir = resolveProposeParentDir({
      simRoot: options.simRoot,
      primaryTop,
    });

    // Auto-repair .git/info/exclude (pure-fs in tracked mode) before creating worktrees so
    // pre-existing tracked repos exclude .sim/worktrees/ and .sim/proposals.json.
    configureVcs(options.simRoot, cfg.vcs_mode, { useGitBinary: false });

    const store = loadProposalStore(options.simRoot);
    const batchId = `B${store.next_id}`;

    const prep = prepareProposalWorktrees({
      simRoot: options.simRoot,
      callingDir: options.callingDir,
      batchId,
      count,
      parentDir,
    });

    const batch: ProposalBatch = {
      id: batchId,
      base_commit: prep.baseCommit,
      created_at: options.now || nowIso(),
      goal,
      ...(baseline ? { baseline } : {}),
      ...(evalCmd ? { eval_cmd: evalCmd } : {}),
      ...(setupCmd ? { setup_cmd: setupCmd } : {}),
      slots: prep.slots,
    };

    store.next_id += 1;
    store.batches.push(batch);
    try {
      saveProposalStore(options.simRoot, store);
    } catch (err) {
      for (const slot of [...prep.slots].reverse()) {
        try {
          removeProposalSlot(primaryTop, primaryBranch, slot, options.simRoot);
        } catch {
          // Best-effort rollback if proposal store write fails.
        }
      }
      throw err;
    }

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

function resolveInitialSharedProblemTarget(options: {
  overrideProblemId?: string;
  overrideName?: string;
  winnerId?: string;
  falsifiedEntries: SelectFalsifiedEntry[];
  batchItemsById: Map<string, QueueItem>;
}): { sharedProblemId?: string; firstNameOverride?: string } {
  if (options.overrideProblemId) {
    return { sharedProblemId: options.overrideProblemId };
  }
  if (options.overrideName) {
    return { firstNameOverride: options.overrideName };
  }
  if (!options.winnerId && options.falsifiedEntries.length > 0) {
    const distinctPids = new Set<string>();
    for (const entry of options.falsifiedEntries) {
      const pid = options.batchItemsById.get(entry.id)?.problem_id;
      if (pid) distinctPids.add(pid);
    }
    if (distinctPids.size > 1) {
      throw new SimError(
        `falsified candidates target multiple problems (${[...distinctPids].join(", ")}); pass 'problem_id' or 'name' to choose one shared P#`,
      );
    }
    if (distinctPids.size === 1) {
      return { sharedProblemId: [...distinctPids][0] };
    }
  }
  return {};
}

function buildTargetOverride(
  sharedProblemId: string | undefined,
  firstNameOverride: string | undefined,
): { problem_id?: string; name?: string } {
  if (sharedProblemId !== undefined) {
    return { problem_id: sharedProblemId };
  }
  if (firstNameOverride !== undefined) {
    return { name: firstNameOverride };
  }
  return {};
}

export async function executeSelect(options: ExecuteSelectOptions): Promise<SelectResult> {
  loadConfig(options.simRoot);
  const { primaryTop, primaryBranch } = requirePrimaryGitWorktree(options.callingDir, "select");

  const dismissAll = Boolean(options.dismissAll);
  const hasWinner = options.winner !== undefined && options.winner.trim() !== "";
  if (hasWinner && dismissAll) {
    throw new SimError("pass either 'winner' or 'dismiss_all: true', not both");
  }
  if (!hasWinner && !dismissAll) {
    throw new SimError("pass either 'winner' (Q#) or 'dismiss_all: true'");
  }
  if (dismissAll && (options.verdict !== undefined || options.observed !== undefined)) {
    throw new SimError("cannot pass 'verdict' or 'observed' with 'dismiss_all: true'; use 'falsified' to record instructive failures");
  }
  if (options.problemId !== undefined && !options.problemId.trim()) {
    throw new SimError("'problem_id' must be a non-empty P# string");
  }
  if (options.name !== undefined && !options.name.trim()) {
    throw new SimError("'name' must be a non-empty string");
  }
  const overrideProblemId = options.problemId?.trim() || undefined;
  const overrideName = options.name?.trim() || undefined;
  if (overrideProblemId && overrideName) {
    throw new SimError("pass either 'problem_id' or 'name', not both");
  }
  if (overrideName && !normalizeName(overrideName)) {
    throw new SimError("'name' must contain at least one letter or digit");
  }

  const store = loadProposalStore(options.simRoot);
  const batch = resolveProposalBatch(store, options.batchId);
  const queue = loadQueue(options.simRoot);

  const batchItemsById = new Map<string, QueueItem>();
  const batchQueueIds: string[] = [];
  for (const slot of batch.slots) {
    for (const item of findMatchingQueueItems(slot, queue.items)) {
      if (!batchItemsById.has(item.id)) {
        batchItemsById.set(item.id, item);
        batchQueueIds.push(item.id);
      }
    }
  }

  let winnerId: string | undefined;
  let winnerVerdict: string | undefined;
  let winnerObserved: string | undefined;
  if (hasWinner) {
    winnerId = canonicalQueueId(options.winner);
    const winnerItem = batchItemsById.get(winnerId);
    if (!winnerItem) {
      const available = batchQueueIds.length > 0 ? batchQueueIds.join(", ") : "none";
      throw new SimError(`${winnerId} does not belong to pending candidates in batch ${batch.id} (available: ${available})`);
    }
    winnerObserved = (options.observed !== undefined ? options.observed : winnerItem.observed ?? "").trim();
    winnerVerdict = (options.verdict !== undefined ? options.verdict : winnerItem.verdict ?? "").trim();
    if (!winnerObserved) {
      throw new SimError(`'observed' is required to select ${winnerId}`);
    }
    if (!winnerVerdict) {
      throw new SimError(`'verdict' is required to select ${winnerId}`);
    }
    if (!isVerdict(winnerVerdict)) {
      throw new SimError(`'verdict' must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(winnerVerdict)}`);
    }
    if (winnerVerdict === "falsified") {
      throw new SimError(
        `cannot select ${winnerId} as 'winner' with verdict 'falsified'; use 'dismiss_all: true' and record it under 'falsified' instead`,
      );
    }
  }

  const falsifiedEntries: SelectFalsifiedEntry[] = [];
  const falsifiedSet = new Set<string>();
  for (const entry of options.falsified ?? []) {
    const qid = canonicalQueueId(entry.id);
    if (qid === winnerId) {
      throw new SimError(`${qid} cannot be both 'winner' and in 'falsified'`);
    }
    if (falsifiedSet.has(qid)) {
      throw new SimError(`duplicate queue id ${qid} in 'falsified'`);
    }
    if (!batchItemsById.has(qid)) {
      const available = batchQueueIds.length > 0 ? batchQueueIds.join(", ") : "none";
      throw new SimError(`${qid} in 'falsified' does not belong to batch ${batch.id} (available: ${available})`);
    }
    const obs = (entry.observed ?? "").trim();
    if (!obs) {
      throw new SimError(`'observed' is required for falsified entry ${qid}`);
    }
    falsifiedSet.add(qid);
    falsifiedEntries.push({ id: qid, observed: obs });
  }

  if (dismissAll && falsifiedEntries.length === 0 && (overrideProblemId || overrideName)) {
    throw new SimError("cannot pass 'problem_id' or 'name' with 'dismiss_all: true' unless 'falsified' entries are provided");
  }

  // Resolve a single shared P# target across the entire batch so competing slots never split into
  // separate P# entries when workers queue with different names.
  const initialTarget = resolveInitialSharedProblemTarget({
    overrideProblemId,
    overrideName,
    winnerId,
    falsifiedEntries,
    batchItemsById,
  });

  // Dry-run ledger mutations for winner and all falsified entries upfront so an invalid target
  // (e.g. archived P#) fails cleanly before landing winner or mutating Git/worktrees.
  if (winnerId || falsifiedEntries.length > 0) {
    const dryLedger = structuredClone(loadLedger(options.simRoot));
    let drySharedProblemId = initialTarget.sharedProblemId;
    if (winnerId) {
      const winnerItem = batchItemsById.get(winnerId)!;
      const winnerLog = buildLogInputFromQueueItem(
        winnerItem,
        {
          ...buildTargetOverride(drySharedProblemId, initialTarget.firstNameOverride),
          verdict: winnerVerdict,
          observed: winnerObserved,
          reverted: false,
        },
        options.style,
      );
      const dryWinnerRes = logAttempt(dryLedger, winnerLog);
      drySharedProblemId = dryWinnerRes.problem.id;
    }
    for (const entry of falsifiedEntries) {
      const item = batchItemsById.get(entry.id)!;
      const falsifiedLog = buildLogInputFromQueueItem(
        item,
        {
          ...buildTargetOverride(drySharedProblemId, initialTarget.firstNameOverride),
          verdict: "falsified",
          observed: entry.observed,
          reverted: true,
        },
        options.style,
      );
      const dryFalsifiedRes = logAttempt(dryLedger, falsifiedLog);
      drySharedProblemId = dryFalsifiedRes.problem.id;
    }
  }

  let sharedProblemId = initialTarget.sharedProblemId;
  let promoted: PromoteQueueResult | undefined;
  if (winnerId) {
    promoted = await executePromoteAccept({
      simRoot: options.simRoot,
      qid: winnerId,
      overrides: {
        ...buildTargetOverride(sharedProblemId, initialTarget.firstNameOverride),
        verdict: winnerVerdict,
        observed: winnerObserved,
        reverted: false,
      },
      style: options.style,
    });
    if (promoted.logResult) {
      sharedProblemId = promoted.logResult.problem.id;
    }
  }

  const falsifiedResults: PromoteQueueResult[] = [];
  for (const entry of falsifiedEntries) {
    const res = await executePromoteAccept({
      simRoot: options.simRoot,
      qid: entry.id,
      overrides: {
        ...buildTargetOverride(sharedProblemId, initialTarget.firstNameOverride),
        verdict: "falsified",
        observed: entry.observed,
        reverted: true,
      },
      style: options.style,
    });
    if (res.logResult) {
      sharedProblemId = res.logResult.problem.id;
    }
    falsifiedResults.push(res);
  }

  const dismissedResults: PromoteQueueResult[] = [];
  for (const qid of batchQueueIds) {
    if (qid === winnerId || falsifiedSet.has(qid)) continue;
    const res = await executePromoteDismiss({ simRoot: options.simRoot, qid });
    dismissedResults.push(res);
  }

  // Clean up any remaining unqueued/crashed-worker slots, dismiss any late-arriving batch Q#, and close the batch.
  const cleanedOrphanSlots: number[] = [];
  const cleanupNotes: string[] = [];
  await withProjectLock(options.simRoot, () => {
    const latestStore = loadProposalStore(options.simRoot);
    const currentBatch = latestStore.batches.find((b) => b.id === batch.id);
    const slotsToClean = currentBatch ? currentBatch.slots : batch.slots;
    const latestQueue = loadQueue(options.simRoot);
    let queueDirty = false;
    for (const slot of slotsToClean) {
      for (const lateItem of findMatchingQueueItems(slot, latestQueue.items)) {
        removeQueueItem(latestQueue, lateItem.id);
        queueDirty = true;
        dismissedResults.push({
          dismissed: true,
          qid: lateItem.id,
          summaryLine: `Dismissed ${lateItem.id}`,
          gitNotes: [],
          warnings: [],
        });
      }
      const rm = removeProposalSlot(primaryTop, primaryBranch, slot, options.simRoot);
      if (rm.removedWorktree || rm.removedBranch) {
        cleanedOrphanSlots.push(slot.index);
      }
      cleanupNotes.push(...rm.notes);
    }
    if (queueDirty) {
      saveQueue(options.simRoot, latestQueue);
    }
    if (currentBatch) {
      removeProposalBatch(latestStore, batch.id);
      saveProposalStore(options.simRoot, latestStore);
      cleanupNotes.push(`closed batch ${batch.id}`);
    }
  });

  const lines: string[] = [];
  if (promoted) {
    lines.push(`Selected ${winnerId} from ${batch.id}: ${promoted.summaryLine}`);
    for (const n of promoted.gitNotes) lines.push(`  git: ${n}`);
    for (const w of promoted.warnings) lines.push(`warning: ${w}`);
  } else {
    lines.push(`Dismissed all candidates in ${batch.id}`);
  }
  for (const f of falsifiedResults) {
    lines.push(`  falsified: ${f.summaryLine}`);
    for (const n of f.gitNotes) lines.push(`    git: ${n}`);
    for (const w of f.warnings) lines.push(`    warning: ${w}`);
  }
  for (const d of dismissedResults) {
    lines.push(`  dismissed: ${d.summaryLine}`);
    for (const n of d.gitNotes) lines.push(`    git: ${n}`);
  }
  for (const n of cleanupNotes) {
    lines.push(`  cleanup: ${n}`);
  }

  return {
    batch_id: batch.id,
    ...(promoted ? { promoted } : {}),
    falsified: falsifiedResults,
    dismissed: dismissedResults,
    cleaned_orphan_slots: cleanedOrphanSlots,
    notes: cleanupNotes,
    text: lines.join("\n") + "\n",
    json: {
      batch_id: batch.id,
      ...(winnerId ? { winner: winnerId } : {}),
      ...(sharedProblemId ? { promoted_problem_id: sharedProblemId } : {}),
      falsified: falsifiedResults.map((f) => f.qid),
      dismissed: dismissedResults.map((d) => d.qid),
      cleaned_orphan_slots: cleanedOrphanSlots,
      notes: cleanupNotes,
    },
  };
}
