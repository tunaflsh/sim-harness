import { loadConfig, withProjectLock, type SimConfig } from "../config.js";
import { SimError } from "../core/errors.js";
import { realpathSafe } from "../core/fs.js";
import { detectGitWorktree } from "../core/git.js";
import { applyPromoteGitAction, commitLedgerIfTracked, continuePromoteGitAction } from "../git/promote.js";
import { resolveQueueCommits, resolveQueueGitProvenance } from "../git/provenance.js";
import {
  OnPushedGuardError,
  PromoteConflictError,
  type OnPushedMode,
  type PendingPromoteOverrides,
} from "../git/types.js";
import { logAttempt } from "../ledger/ops.js";
import { findByName, getProblem, loadLedger, saveLedger } from "../ledger/store.js";
import type { LogAttemptInput, LogResult, Problem } from "../ledger/types.js";
import { loadProposalStore } from "../proposals.js";
import {
  applyQueueRemap,
  canonicalQueueId,
  enqueueAttempt,
  getQueueItem,
  loadQueue,
  removeQueueItem,
  saveQueue,
  type QueueItem,
} from "../queue.js";
import { checkTools, dismissSkillDraft, formatToolReport } from "../tool-gate/drafts.js";
import type { ToolReport, ToolReportDict } from "../tool-gate/types.js";

export interface ExecuteQueueOptions {
  simRoot: string;
  worktreeRoot: string;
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
  timestamp?: string;
  baseCommit?: string;
  tipCommit?: string;
  backfill?: boolean;
}

export interface QueueResult {
  item: QueueItem;
  warnings: string[];
  summaryLine: string;
}

function resolveExistingTargetProblem(
  simRoot: string,
  pid?: string,
  name?: string,
): Problem | undefined {
  if (pid !== undefined) {
    const ledger = loadLedger(simRoot);
    return getProblem(ledger, pid);
  }
  if (name !== undefined && name.trim()) {
    const ledger = loadLedger(simRoot);
    return findByName(ledger, name) ?? undefined;
  }
  return undefined;
}

export async function executeQueue(options: ExecuteQueueOptions): Promise<QueueResult> {
  return withProjectLock(options.simRoot, () => {
    const existingProblem = resolveExistingTargetProblem(options.simRoot, options.pid, options.name);
    if (options.backfill && (options.baseCommit !== undefined || options.tipCommit !== undefined)) {
      throw new SimError("cannot combine 'backfill' with 'base_commit' or 'tip_commit'");
    }
    const queue = loadQueue(options.simRoot);
    const resolvedCommits = resolveQueueCommits(options.worktreeRoot, options.commits);
    const gitProv = options.backfill
      ? {}
      : resolveQueueGitProvenance(
          options.worktreeRoot,
          { baseCommit: options.baseCommit, tipCommit: options.tipCommit },
          queue.items,
          options.simRoot,
        );
    const res = enqueueAttempt(queue, {
      pid: options.pid,
      name: options.name,
      what: options.what,
      predicted: options.predicted,
      observed: options.observed,
      verdict: options.verdict,
      reverted: options.reverted,
      files: options.files ?? [],
      evidence: options.evidence ?? [],
      commits: resolvedCommits,
      timestamp: options.timestamp,
      existingProblem,
      ...gitProv,
    });
    const warnings = [...res.warnings];
    if (
      options.backfill &&
      resolvedCommits.length === 0 &&
      res.item.evidence.length === 0 &&
      detectGitWorktree(options.worktreeRoot) !== null
    ) {
      warnings.push(
        "backfill entry inside a Git repo omits both 'commits' and 'evidence'; pass 'commits' with the relevant Git commit SHA(s) so future sessions can trace it directly with git show",
      );
    }
    saveQueue(options.simRoot, queue);
    const target = res.item.problem_id ? `-> ${res.item.problem_id}` : `new: ${res.item.name}`;
    const state = res.item.verdict ?? "awaiting feedback";
    return {
      item: res.item,
      warnings,
      summaryLine: `Queued ${res.item.id} (${target} | ${state})`,
    };
  });
}

export interface PromoteMessageStyle {
  observedLabel?: string;
  verdictLabel?: string;
  rerunPromoteHint?: (qid: string) => string;
}

export function buildLogInputFromQueueItem(
  item: QueueItem,
  overrides: PendingPromoteOverrides,
  style: PromoteMessageStyle = {},
): LogAttemptInput {
  const targetPid = overrides.problem_id ?? (overrides.name !== undefined ? undefined : item.problem_id);
  const targetName = overrides.name ?? (overrides.problem_id !== undefined ? undefined : item.name);
  const observed = overrides.observed !== undefined ? overrides.observed : item.observed ?? "";
  const verdict = overrides.verdict !== undefined ? overrides.verdict : item.verdict ?? "";

  const observedLabel = style.observedLabel ?? "'observed'";
  const verdictLabel = style.verdictLabel ?? "'verdict'";
  if (!observed.trim()) {
    throw new SimError(`${observedLabel} is required to promote ${item.id} (currently awaiting feedback)`);
  }
  if (!verdict.trim()) {
    throw new SimError(`${verdictLabel} is required to promote ${item.id} (currently awaiting feedback)`);
  }

  return {
    pid: targetPid,
    name: targetName,
    what: item.what,
    predicted: item.predicted,
    observed,
    verdict,
    reverted: overrides.reverted !== undefined ? overrides.reverted : item.reverted,
    files: item.files,
    evidence: item.evidence,
    ...(item.commits && item.commits.length > 0 ? { commits: item.commits } : {}),
    timestamp: item.timestamp || undefined,
  };
}

function mergeCommitLists(explicit?: string[], landed?: string[]): string[] {
  const out: string[] = [];
  for (const list of [explicit, landed]) {
    if (!list) continue;
    for (const sha of list) {
      const lower = sha.trim().toLowerCase();
      if (lower && !out.includes(lower)) {
        out.push(lower);
      }
    }
  }
  return out;
}

export interface PromoteQueueResult {
  dismissed: boolean;
  qid: string;
  summaryLine: string;
  gitNotes: string[];
  warnings: string[];
  logResult?: LogResult;
}

function formatPromoteSuccess(qid: string, res: LogResult): string {
  const revertedNote = res.attempt.reverted ? " (reverted)" : "";
  const verb = res.created ? "Created" : "Updated";
  return `Promoted ${qid} -> ${verb} ${res.problem.id}: attempt ${res.attempt.attempt} ${res.attempt.verdict}${revertedNote}`;
}

export function assertNotInProposalSlot(simRoot: string, callingWorktreeRoot?: string): void {
  if (!callingWorktreeRoot) return;
  const callerReal = realpathSafe(callingWorktreeRoot);
  if (callerReal === realpathSafe(simRoot)) return;
  const store = loadProposalStore(simRoot);
  for (const batch of store.batches) {
    for (const slot of batch.slots) {
      if (realpathSafe(slot.worktree) === callerReal) {
        throw new SimError(
          `cannot promote or dismiss inside active proposal batch ${batch.id} worktree (slot ${slot.index}); omit promote/dismiss to stage Q# for Selector evaluation`,
        );
      }
    }
  }
}

export interface ExecuteRecordOneStepOptions extends ExecuteQueueOptions {
  onPushed?: OnPushedMode;
  style?: PromoteMessageStyle;
}

export async function executeRecordOneStep(options: ExecuteRecordOneStepOptions): Promise<PromoteQueueResult> {
  const style = options.style ?? {};
  const observedLabel = style.observedLabel ?? "'observed'";
  const verdictLabel = style.verdictLabel ?? "'verdict'";
  if (!options.observed || !options.observed.trim()) {
    throw new SimError(`${observedLabel} is required when promoting directly`);
  }
  if (!options.verdict || !options.verdict.trim()) {
    throw new SimError(`${verdictLabel} is required when promoting directly`);
  }
  if (options.backfill && (options.baseCommit !== undefined || options.tipCommit !== undefined)) {
    throw new SimError("cannot combine 'backfill' with 'base_commit' or 'tip_commit'");
  }

  return withProjectLock(options.simRoot, () => {
    assertNotInProposalSlot(options.simRoot, options.worktreeRoot);

    const existingProblem = resolveExistingTargetProblem(options.simRoot, options.pid, options.name);

    const queue = loadQueue(options.simRoot);
    const resolvedCommits = resolveQueueCommits(options.worktreeRoot, options.commits);
    const gitProv = options.backfill
      ? {}
      : resolveQueueGitProvenance(
          options.worktreeRoot,
          { baseCommit: options.baseCommit, tipCommit: options.tipCommit },
          queue.items,
          options.simRoot,
        );

    const staged = enqueueAttempt(queue, {
      pid: options.pid,
      name: options.name,
      what: options.what,
      predicted: options.predicted,
      observed: options.observed,
      verdict: options.verdict,
      reverted: options.reverted,
      files: options.files ?? [],
      evidence: options.evidence ?? [],
      commits: resolvedCommits,
      timestamp: options.timestamp,
      existingProblem,
      ...gitProv,
    });
    const item = staged.item;
    const warnings = [...staged.warnings];
    if (
      options.backfill &&
      resolvedCommits.length === 0 &&
      item.evidence.length === 0 &&
      detectGitWorktree(options.worktreeRoot) !== null
    ) {
      warnings.push(
        "backfill entry inside a Git repo omits both 'commits' and 'evidence'; pass 'commits' with the relevant Git commit SHA(s) so future sessions can trace it directly with git show",
      );
    }

    const logInput = buildLogInputFromQueueItem(item, {}, style);
    const dryRun = logAttempt(structuredClone(loadLedger(options.simRoot)), logInput);

    let gitRes;
    try {
      gitRes = applyPromoteGitAction({
        simRoot: options.simRoot,
        qid: item.id,
        provenance: item,
        mode: dryRun.attempt.reverted ? "drop" : "land",
        onPushed: options.onPushed,
        otherPending: queue.items.filter((x) => x.id !== item.id),
      });
    } catch (err) {
      if (err instanceof PromoteConflictError) {
        item.pending_git_op = { ...err.pendingGitOp, dismiss: false };
        saveQueue(options.simRoot, queue);
      } else if (err instanceof OnPushedGuardError) {
        saveQueue(options.simRoot, queue);
      }
      throw err;
    }

    applyQueueRemap(queue, gitRes.remappedCommits);
    const ledger = loadLedger(options.simRoot);
    const mergedCommits = mergeCommitLists(logInput.commits, gitRes.landedCommits);
    const finalLogInput: LogAttemptInput =
      mergedCommits.length > 0 ? { ...logInput, commits: mergedCommits } : logInput;
    const res = logAttempt(ledger, finalLogInput);
    saveLedger(options.simRoot, ledger);
    removeQueueItem(queue, item.id);
    if (queue.items.length > 0) {
      saveQueue(options.simRoot, queue);
    }

    const commitNote = commitLedgerIfTracked(
      options.simRoot,
      loadConfig(options.simRoot),
      `sim: record ${res.problem.id}A${res.attempt.attempt} (${res.attempt.verdict})`,
    );
    const gitNotes = commitNote ? [...gitRes.notes, commitNote] : gitRes.notes;
    const revertedNote = res.attempt.reverted ? " (reverted)" : "";
    const verb = res.created ? "Created" : "Updated";
    const mergedWarnings = [...warnings, ...res.warnings.filter((w) => !warnings.includes(w))];

    return {
      dismissed: false,
      qid: item.id,
      summaryLine: `Recorded -> ${verb} ${res.problem.id}: attempt ${res.attempt.attempt} ${res.attempt.verdict}${revertedNote}`,
      gitNotes,
      warnings: mergedWarnings,
      logResult: res,
    };
  });
}

export interface ExecutePromoteContinueOptions {
  simRoot: string;
  callingWorktreeRoot?: string;
  qid: string;
  dismiss?: boolean;
  overrides?: PendingPromoteOverrides;
  style?: PromoteMessageStyle;
}

export async function executePromoteContinue(options: ExecutePromoteContinueOptions): Promise<PromoteQueueResult> {
  const canonicalQid = canonicalQueueId(options.qid);
  const explicitOverrides = options.overrides ?? {};
  const style = options.style ?? {};
  const rerunHint = style.rerunPromoteHint ?? ((id: string) => `\`record\` for ${id} without \`continue: true\``);

  return withProjectLock(options.simRoot, () => {
    assertNotInProposalSlot(options.simRoot, options.callingWorktreeRoot);
    const queue = loadQueue(options.simRoot);
    const item = getQueueItem(queue, canonicalQid);
    const pendingOp = item.pending_git_op;
    if (!pendingOp) {
      throw new SimError(`${item.id} has no pending git conflict to continue; run ${rerunHint(item.id)}`);
    }
    if (options.dismiss && !pendingOp.dismiss) {
      throw new SimError(
        `cannot dismiss ${item.id} while continuing a ${pendingOp.kind} conflict; abort with \`git ${pendingOp.kind} --abort\` first, then dismiss ${item.id}`,
      );
    }

    const effectiveDismiss = Boolean(options.dismiss) || pendingOp.dismiss;
    const savedOv = pendingOp.overrides ?? {};
    const mergedOv: PendingPromoteOverrides = {
      ...savedOv,
      ...explicitOverrides,
    };
    if (explicitOverrides.problem_id !== undefined && explicitOverrides.name === undefined) {
      delete mergedOv.name;
    } else if (explicitOverrides.name !== undefined && explicitOverrides.problem_id === undefined) {
      delete mergedOv.problem_id;
    }
    // Validate required inputs and dry-run logAttempt before mutating git, then load the fresh
    // ledger AFTER git finishes (so any rebase --autostash of tracked .sim/ledger.json has popped).
    const logInput = effectiveDismiss ? null : buildLogInputFromQueueItem(item, mergedOv, style);
    if (logInput) {
      logAttempt(structuredClone(loadLedger(options.simRoot)), logInput);
    }

    let gitRes;
    try {
      gitRes = continuePromoteGitAction({
        simRoot: options.simRoot,
        qid: item.id,
        provenance: item,
        pendingOp,
        otherPending: queue.items.filter((x) => x.id !== item.id),
      });
    } catch (err) {
      if (err instanceof PromoteConflictError) {
        item.pending_git_op = {
          ...err.pendingGitOp,
          dismiss: effectiveDismiss,
          ...(Object.keys(mergedOv).length > 0 ? { overrides: mergedOv } : {}),
        };
        saveQueue(options.simRoot, queue);
      }
      throw err;
    }

    if (gitRes.aborted) {
      delete item.pending_git_op;
      saveQueue(options.simRoot, queue);
      throw new SimError(`${pendingOp.kind} for ${item.id} appears to have been aborted; re-run ${rerunHint(item.id)}`);
    }

    applyQueueRemap(queue, gitRes.remappedCommits);
    if (effectiveDismiss) {
      removeQueueItem(queue, canonicalQid);
      saveQueue(options.simRoot, queue);
      return {
        dismissed: true,
        qid: item.id,
        summaryLine: `Dismissed ${item.id}`,
        gitNotes: gitRes.notes,
        warnings: [],
      };
    }

    const ledger = loadLedger(options.simRoot);
    const mergedCommits = mergeCommitLists(logInput!.commits, gitRes.landedCommits);
    const finalLogInput: LogAttemptInput =
      mergedCommits.length > 0 ? { ...logInput!, commits: mergedCommits } : logInput!;
    const res = logAttempt(ledger, finalLogInput);
    saveLedger(options.simRoot, ledger);
    removeQueueItem(queue, canonicalQid);
    saveQueue(options.simRoot, queue);
    const commitNote = commitLedgerIfTracked(
      options.simRoot,
      loadConfig(options.simRoot),
      `sim: promote ${item.id} -> ${res.problem.id}A${res.attempt.attempt} (${res.attempt.verdict})`,
    );
    const gitNotes = commitNote ? [...gitRes.notes, commitNote] : gitRes.notes;

    return {
      dismissed: false,
      qid: item.id,
      summaryLine: formatPromoteSuccess(item.id, res),
      gitNotes,
      warnings: res.warnings,
      logResult: res,
    };
  });
}

export interface ExecutePromoteDismissOptions {
  simRoot: string;
  callingWorktreeRoot?: string;
  qid: string;
  onPushed?: OnPushedMode;
}

export async function executePromoteDismiss(options: ExecutePromoteDismissOptions): Promise<PromoteQueueResult> {
  const canonicalQid = canonicalQueueId(options.qid);

  return withProjectLock(options.simRoot, () => {
    assertNotInProposalSlot(options.simRoot, options.callingWorktreeRoot);
    const queue = loadQueue(options.simRoot);
    const item = getQueueItem(queue, canonicalQid);
    delete item.pending_git_op;

    let gitRes;
    try {
      gitRes = applyPromoteGitAction({
        simRoot: options.simRoot,
        qid: item.id,
        provenance: item,
        mode: "drop",
        onPushed: options.onPushed,
        otherPending: queue.items.filter((x) => x.id !== item.id),
      });
    } catch (err) {
      if (err instanceof PromoteConflictError) {
        item.pending_git_op = { ...err.pendingGitOp, dismiss: true };
        saveQueue(options.simRoot, queue);
      }
      throw err;
    }

    applyQueueRemap(queue, gitRes.remappedCommits);
    removeQueueItem(queue, canonicalQid);
    saveQueue(options.simRoot, queue);

    return {
      dismissed: true,
      qid: item.id,
      summaryLine: `Dismissed ${item.id}`,
      gitNotes: gitRes.notes,
      warnings: [],
    };
  });
}

export interface ExecutePromoteAcceptOptions {
  simRoot: string;
  callingWorktreeRoot?: string;
  qid: string;
  onPushed?: OnPushedMode;
  overrides?: PendingPromoteOverrides;
  style?: PromoteMessageStyle;
}

export async function executePromoteAccept(options: ExecutePromoteAcceptOptions): Promise<PromoteQueueResult> {
  const canonicalQid = canonicalQueueId(options.qid);
  const explicitOverrides = options.overrides ?? {};
  const style = options.style ?? {};

  return withProjectLock(options.simRoot, () => {
    assertNotInProposalSlot(options.simRoot, options.callingWorktreeRoot);
    const queue = loadQueue(options.simRoot);
    const item = getQueueItem(queue, canonicalQid);
    delete item.pending_git_op;

    const logInput = buildLogInputFromQueueItem(item, explicitOverrides, style);
    const dryRun = logAttempt(structuredClone(loadLedger(options.simRoot)), logInput);

    let gitRes;
    try {
      gitRes = applyPromoteGitAction({
        simRoot: options.simRoot,
        qid: item.id,
        provenance: item,
        mode: dryRun.attempt.reverted ? "drop" : "land",
        onPushed: options.onPushed,
        otherPending: queue.items.filter((x) => x.id !== item.id),
      });
    } catch (err) {
      if (err instanceof PromoteConflictError) {
        item.pending_git_op = {
          ...err.pendingGitOp,
          dismiss: false,
          ...(Object.keys(explicitOverrides).length > 0 ? { overrides: explicitOverrides } : {}),
        };
        saveQueue(options.simRoot, queue);
      }
      throw err;
    }

    applyQueueRemap(queue, gitRes.remappedCommits);
    const ledger = loadLedger(options.simRoot);
    const mergedCommits = mergeCommitLists(logInput.commits, gitRes.landedCommits);
    const finalLogInput: LogAttemptInput =
      mergedCommits.length > 0 ? { ...logInput, commits: mergedCommits } : logInput;
    const res = logAttempt(ledger, finalLogInput);
    saveLedger(options.simRoot, ledger);
    removeQueueItem(queue, canonicalQid);
    saveQueue(options.simRoot, queue);
    const commitNote = commitLedgerIfTracked(
      options.simRoot,
      loadConfig(options.simRoot),
      `sim: promote ${item.id} -> ${res.problem.id}A${res.attempt.attempt} (${res.attempt.verdict})`,
    );
    const gitNotes = commitNote ? [...gitRes.notes, commitNote] : gitRes.notes;

    return {
      dismissed: false,
      qid: item.id,
      summaryLine: formatPromoteSuccess(item.id, res),
      gitNotes,
      warnings: res.warnings,
      logResult: res,
    };
  });
}

export interface ExecuteDismissSkillOptions {
  simRoot: string;
  worktreeRoot: string;
  skill: string;
}

export interface DismissSkillResult {
  path: string;
  summaryLine: string;
}

export async function executeDismissSkill(options: ExecuteDismissSkillOptions): Promise<DismissSkillResult> {
  const rel = await withProjectLock(options.simRoot, () => dismissSkillDraft(options.worktreeRoot, options.skill));
  return {
    path: rel,
    summaryLine: `Dismissed ${rel}`,
  };
}

export interface ExecutePromoteSkillsOptions {
  simRoot: string;
  worktreeRoot: string;
  skill?: string;
  strict?: boolean;
}

export interface PromoteSkillsResult {
  config: SimConfig;
  report: ToolReport;
  failed: boolean;
  text: string;
  json: ToolReportDict;
}

export async function executePromoteSkills(options: ExecutePromoteSkillsOptions): Promise<PromoteSkillsResult> {
  const { cfg, report } = await withProjectLock(options.simRoot, () => {
    const loaded = loadConfig(options.simRoot);
    return {
      cfg: loaded,
      report: checkTools(options.worktreeRoot, loaded, { promote: true, skill: options.skill }),
    };
  });
  const targetName =
    options.skill !== undefined && options.skill.trim() !== ""
      ? report.promoted[0]?.name ?? options.skill.trim().replace(/\.md$/i, "")
      : null;
  const matchedTool = targetName ? report.tools.find((t) => t.name === targetName) : undefined;
  const targetOk = targetName
    ? matchedTool !== undefined
      ? matchedTool.ok
      : report.promoted.some((p) => p.name === targetName)
    : report.ok;
  const hasInvalidDraft =
    report.standalone_drafts.some((d) => !d.ok) || report.tools.some((t) => t.draft !== undefined && !t.draft.ok);
  const failed = targetName
    ? !targetOk || (!report.ok && Boolean(options.strict))
    : hasInvalidDraft || (!report.ok && (Boolean(options.strict) || cfg.tool_gate_mode === "enforce"));
  return {
    config: cfg,
    report,
    failed,
    text: formatToolReport(report),
    json: report.toDict(),
  };
}
