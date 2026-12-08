import type { SimConfig } from "../config/constants.js";
import { withProjectLock } from "../config/roots.js";
import { loadConfig } from "../config/schema.js";
import { SimError } from "../core/errors.js";
import { continuePromoteGitAction } from "../git/continue.js";
import { applyPromoteGitAction } from "../git/land-drop.js";
import { resolveQueueGitProvenance } from "../git/provenance.js";
import { PromoteConflictError, type PendingPromoteOverrides } from "../git/types.js";
import { logAttempt } from "../ledger/ops.js";
import { loadLedger, resolveId, saveLedger } from "../ledger/store.js";
import type { LogAttemptInput, LogResult } from "../ledger/types.js";
import { enqueueAttempt } from "../queue/ops.js";
import { applyQueueRemap, canonicalQueueId, getQueueItem, loadQueue, removeQueueItem, saveQueue } from "../queue/store.js";
import type { QueueItem } from "../queue/types.js";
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
  reopen?: boolean;
  files?: string[];
  evidence?: string[];
  tags?: string[];
  harness?: string;
  model?: string;
  timestamp?: string;
  baseCommit?: string;
  tipCommit?: string;
  env?: NodeJS.ProcessEnv;
}

export interface QueueResult {
  item: QueueItem;
  warnings: string[];
  summaryLine: string;
}

export async function executeQueue(options: ExecuteQueueOptions): Promise<QueueResult> {
  const env = options.env ?? process.env;
  return withProjectLock(options.simRoot, () => {
    if (options.pid !== undefined) {
      const ledger = loadLedger(options.simRoot);
      resolveId(ledger, options.pid);
    }
    const queue = loadQueue(options.simRoot);
    const gitProv = resolveQueueGitProvenance(
      options.worktreeRoot,
      { baseCommit: options.baseCommit, tipCommit: options.tipCommit },
      queue.items,
    );
    const res = enqueueAttempt(queue, {
      pid: options.pid,
      name: options.name,
      what: options.what,
      predicted: options.predicted,
      observed: options.observed,
      verdict: options.verdict,
      reopen: options.reopen,
      reverted: options.reverted,
      files: options.files ?? [],
      evidence: options.evidence ?? [],
      tags: options.tags ?? [],
      harness: options.harness ?? env.SIM_HARNESS ?? "",
      model: options.model ?? env.SIM_MODEL ?? "",
      timestamp: options.timestamp,
      ...gitProv,
    });
    saveQueue(options.simRoot, queue);
    const target = res.item.problem_id ? `-> ${res.item.problem_id}` : `new: ${res.item.name}`;
    const state = res.item.verdict ?? "awaiting feedback";
    return {
      item: res.item,
      warnings: res.warnings,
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
  env: NodeJS.ProcessEnv = process.env,
  style: PromoteMessageStyle = {},
): LogAttemptInput {
  const targetPid = overrides.problem_id ?? (overrides.name !== undefined ? undefined : item.problem_id);
  const targetName = overrides.name ?? (overrides.problem_id !== undefined ? undefined : item.name);
  const what = overrides.what !== undefined ? overrides.what : item.what;
  const predicted = overrides.predicted !== undefined ? overrides.predicted : item.predicted;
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
    what,
    predicted,
    observed,
    verdict,
    reverted: overrides.reverted !== undefined ? overrides.reverted : item.reverted,
    reopen: overrides.reopen !== undefined ? overrides.reopen : Boolean(item.reopen),
    files: overrides.files ? [...item.files, ...overrides.files] : item.files,
    evidence: overrides.evidence ? [...item.evidence, ...overrides.evidence] : item.evidence,
    tags: overrides.tags ? [...item.tags, ...overrides.tags] : item.tags,
    harness: overrides.harness !== undefined ? overrides.harness : item.harness || env.SIM_HARNESS || "",
    model: overrides.model !== undefined ? overrides.model : item.model || env.SIM_MODEL || "",
    timestamp: overrides.timestamp !== undefined ? overrides.timestamp : item.timestamp || undefined,
  };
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
  const reopenedNote = res.reopened ? " (reopened)" : "";
  const revertedNote = res.attempt.reverted ? " (reverted)" : "";
  const verb = res.created ? "Created" : "Updated";
  return `Promoted ${qid} -> ${verb} ${res.problem.id}${reopenedNote}: attempt ${res.attempt.attempt} ${res.attempt.verdict}${revertedNote}`;
}

export interface ExecutePromoteContinueOptions {
  simRoot: string;
  qid: string;
  dismiss?: boolean;
  overrides?: PendingPromoteOverrides;
  env?: NodeJS.ProcessEnv;
  style?: PromoteMessageStyle;
}

export async function executePromoteContinue(options: ExecutePromoteContinueOptions): Promise<PromoteQueueResult> {
  const canonicalQid = canonicalQueueId(options.qid);
  const env = options.env ?? process.env;
  const explicitOverrides = options.overrides ?? {};
  const style = options.style ?? {};
  const rerunHint = style.rerunPromoteHint ?? ((id: string) => `\`promote\` for ${id} without \`continue: true\``);

  return withProjectLock(options.simRoot, () => {
    const queue = loadQueue(options.simRoot);
    const item = getQueueItem(queue, canonicalQid);
    const pendingOp = item.pending_git_op;
    if (!pendingOp) {
      throw new SimError(`${item.id} has no pending git conflict to continue; run ${rerunHint(item.id)}`);
    }

    const effectiveDismiss = Boolean(options.dismiss) || pendingOp.dismiss;
    const mergedOv: PendingPromoteOverrides = { ...(pendingOp.overrides ?? {}), ...explicitOverrides };
    // Validate required inputs before continuing git, then load the fresh ledger AFTER git finishes
    // (so any rebase --autostash of tracked .sim/ledger.json has been popped before we append to it).
    const logInput = effectiveDismiss ? null : buildLogInputFromQueueItem(item, mergedOv, env, style);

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
    const res = logAttempt(ledger, logInput!);
    saveLedger(options.simRoot, ledger);
    removeQueueItem(queue, canonicalQid);
    saveQueue(options.simRoot, queue);

    return {
      dismissed: false,
      qid: item.id,
      summaryLine: formatPromoteSuccess(item.id, res),
      gitNotes: gitRes.notes,
      warnings: res.warnings,
      logResult: res,
    };
  });
}

export interface ExecutePromoteDismissOptions {
  simRoot: string;
  qid: string;
  useGit?: boolean;
}

export async function executePromoteDismiss(options: ExecutePromoteDismissOptions): Promise<PromoteQueueResult> {
  const canonicalQid = canonicalQueueId(options.qid);
  const useGit = options.useGit ?? true;

  return withProjectLock(options.simRoot, () => {
    const queue = loadQueue(options.simRoot);
    const item = getQueueItem(queue, canonicalQid);
    delete item.pending_git_op;

    let gitRes;
    try {
      gitRes = useGit
        ? applyPromoteGitAction({
            simRoot: options.simRoot,
            qid: item.id,
            provenance: item,
            mode: "drop",
            otherPending: queue.items.filter((x) => x.id !== item.id),
          })
        : { notes: [] };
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
  qid: string;
  useGit?: boolean;
  overrides?: PendingPromoteOverrides;
  env?: NodeJS.ProcessEnv;
  style?: PromoteMessageStyle;
}

export async function executePromoteAccept(options: ExecutePromoteAcceptOptions): Promise<PromoteQueueResult> {
  const canonicalQid = canonicalQueueId(options.qid);
  const useGit = options.useGit ?? true;
  const env = options.env ?? process.env;
  const explicitOverrides = options.overrides ?? {};
  const style = options.style ?? {};

  return withProjectLock(options.simRoot, () => {
    const queue = loadQueue(options.simRoot);
    const item = getQueueItem(queue, canonicalQid);
    delete item.pending_git_op;

    const ledger = loadLedger(options.simRoot);
    const res = logAttempt(ledger, buildLogInputFromQueueItem(item, explicitOverrides, env, style));

    let gitRes;
    try {
      gitRes = useGit
        ? applyPromoteGitAction({
            simRoot: options.simRoot,
            qid: item.id,
            provenance: item,
            mode: res.attempt.reverted ? "drop" : "land",
            otherPending: queue.items.filter((x) => x.id !== item.id),
          })
        : { notes: [] };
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
    saveLedger(options.simRoot, ledger);
    removeQueueItem(queue, canonicalQid);
    saveQueue(options.simRoot, queue);

    return {
      dismissed: false,
      qid: item.id,
      summaryLine: formatPromoteSuccess(item.id, res),
      gitNotes: gitRes.notes,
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
  const failed = !report.ok && (Boolean(options.strict) || cfg.tool_gate_mode === "enforce");
  return {
    config: cfg,
    report,
    failed,
    text: formatToolReport(report),
    json: report.toDict(),
  };
}
