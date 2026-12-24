import * as path from "node:path";
import { executeInit } from "../app/init.js";
import { executeArchive, executeConsolidate } from "../app/ledger-ops.js";
import { executeProposePrepare, executeProposeStatus, executeSelect, } from "../app/propose.js";
import { executeCheckTools, executeFind, executeMultiSummary, executeSummary, recordExtraSummaryUsage, } from "../app/query.js";
import { executeDismissSkill, executePromoteAccept, executePromoteContinue, executePromoteDismiss, executePromoteSkills, executeQueue, executeRecordOneStep, } from "../app/queue-promote.js";
import { CONFIG_FILE, resolveSimRoots, SIM_DIR, TOOL_GATE_MODES, VCS_MODES, VERSION, } from "../config.js";
import { SimError } from "../core/errors.js";
import { isPlainObject } from "../core/utils.js";
import { ON_PUSHED_MODES } from "../git/types.js";
import { LEDGER_FILE } from "../ledger/store.js";
import { isVerdict, VERDICTS } from "../ledger/types.js";
import { isQueueId } from "../queue.js";
import { buildUsageEvent, extractErrorInfo, isUsageToolName, recordUsageEvent, } from "../usage/store.js";
import { optBool, optInt, optNonEmptyString, optString, optStringArray, rejectUnknownKeys, reqString, requireProjectRoots, resolveStartCwd, } from "./args.js";
import { SIM_TOOL_NAMES, TOOL_BY_NAME } from "./schemas.js";
const MCP_PROMOTE_STYLE = {
    observedLabel: "'observed'",
    verdictLabel: "'verdict'",
    rerunPromoteHint: (id) => `\`record\` for ${id} without \`continue: true\``,
};
const NEW_ATTEMPT_ONLY_KEYS = [
    "what",
    "predicted",
    "files",
    "evidence",
    "commits",
    "timestamp",
    "base_commit",
    "tip_commit",
    "backfill",
];
function extractPromoteOverrides(rawArgs) {
    const overridePid = optNonEmptyString(rawArgs, "problem_id");
    const overrideName = optNonEmptyString(rawArgs, "name");
    if (overridePid && overrideName) {
        throw new SimError("pass either 'problem_id' or 'name', not both");
    }
    const observed = optString(rawArgs, "observed");
    const verdict = optString(rawArgs, "verdict");
    if (verdict !== undefined && !isVerdict(verdict)) {
        throw new SimError(`'verdict' must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(verdict)}`);
    }
    const reverted = optBool(rawArgs, "reverted");
    return {
        ...(overridePid !== undefined ? { problem_id: overridePid } : {}),
        ...(overrideName !== undefined ? { name: overrideName } : {}),
        ...(observed !== undefined ? { observed } : {}),
        ...(verdict !== undefined ? { verdict } : {}),
        ...(reverted !== undefined ? { reverted } : {}),
    };
}
export async function executeSimTool(toolName, rawArgs, opts = {}) {
    const startMs = Date.now();
    const channel = opts.channel ?? "mcp";
    let resolvedCwd;
    let usageRoots = null;
    const usageMeta = {};
    const emitSuccess = (tool, roots, result, errorCode, errorMsg) => {
        const ok = !result.isError;
        recordUsageEvent(roots.simRoot, buildUsageEvent({
            tool,
            channel,
            ok,
            durationMs: Date.now() - startMs,
            linkedWorktree: roots.worktreeRoot !== roots.simRoot,
            errorCode: ok ? undefined : errorCode,
            error: ok ? undefined : errorMsg,
            meta: usageMeta,
        }));
        return result;
    };
    try {
        const toolDef = TOOL_BY_NAME.get(toolName);
        if (!toolDef) {
            throw new SimError(`unknown tool ${JSON.stringify(toolName)}; expected one of ${SIM_TOOL_NAMES.join(", ")}`);
        }
        if (!isPlainObject(rawArgs)) {
            throw new SimError("tool arguments must be a JSON object");
        }
        rejectUnknownKeys(toolDef, rawArgs);
        const cwd = resolveStartCwd(rawArgs, opts.defaultCwd);
        resolvedCwd = cwd;
        switch (toolDef.name) {
            case "init": {
                const shouldInstallHook = optBool(rawArgs, "install_git_hook") ?? false;
                const toolsDir = optString(rawArgs, "tools_dir");
                const skillsDir = optString(rawArgs, "skills_dir");
                const toolGateMode = optString(rawArgs, "tool_gate_mode");
                const toolsIgnore = optStringArray(rawArgs, "tools_ignore", "tools_ignore must be a list of glob strings");
                const budget = optInt(rawArgs, "summary_budget_chars");
                const vcsMode = optString(rawArgs, "vcs_mode");
                const syncTargets = optStringArray(rawArgs, "sync_targets", "sync_targets must be a list of relative file path strings");
                const queueRule = optString(rawArgs, "queue_rule");
                const toolRule = optString(rawArgs, "tool_rule");
                if (toolGateMode !== undefined && !TOOL_GATE_MODES.includes(toolGateMode)) {
                    throw new SimError(`tool_gate_mode must be one of ${TOOL_GATE_MODES.join(", ")}`);
                }
                if (vcsMode !== undefined && !VCS_MODES.includes(vcsMode)) {
                    throw new SimError(`vcs_mode must be one of ${VCS_MODES.join(", ")}`);
                }
                const outcome = await executeInit({
                    root: cwd,
                    installGitHook: shouldInstallHook,
                    createDir: true,
                    validateExistingLedger: true,
                    preValidate: true,
                    worktreeLabel: "'init'",
                    patch: {
                        ...(toolsDir !== undefined ? { toolsDir } : {}),
                        ...(skillsDir !== undefined ? { skillsDir } : {}),
                        ...(toolGateMode !== undefined ? { toolGateMode: toolGateMode } : {}),
                        ...(toolsIgnore !== undefined ? { toolsIgnore } : {}),
                        ...(budget !== undefined ? { summaryBudgetChars: budget } : {}),
                        ...(vcsMode !== undefined ? { vcsMode: vcsMode } : {}),
                        ...(syncTargets !== undefined ? { syncTargets } : {}),
                        ...(queueRule !== undefined ? { queueRule } : {}),
                        ...(toolRule !== undefined ? { toolRule } : {}),
                    },
                });
                usageRoots = { simRoot: outcome.root, worktreeRoot: outcome.root };
                usageMeta.outcome = outcome.existing ? "reconfigured" : "initialized";
                const ledgerStatus = outcome.ledgerCreated ? "created" : "kept existing";
                const lines = [
                    `${outcome.existing ? "Reconfigured" : "Initialized"} sim-harness in ${outcome.root}`,
                    `  config: ${SIM_DIR}/${CONFIG_FILE}`,
                    `  ledger: ${SIM_DIR}/${LEDGER_FILE} (${ledgerStatus})`,
                ];
                for (const note of outcome.vcsMessages) {
                    lines.push(`  vcs:    ${note}`);
                }
                for (const [target, status] of outcome.syncResults) {
                    lines.push(`  sync:   ${target} (${status})`);
                }
                if (outcome.hookNote) {
                    lines.push(`  hook:   ${outcome.hookNote}`);
                }
                if (outcome.upgradedFrom) {
                    lines.push(`  upgraded: v${outcome.upgradedFrom} -> v${VERSION}`);
                }
                for (const w of outcome.warnings) {
                    lines.push(`warning: ${w}`);
                }
                if (outcome.migrationNotes) {
                    lines.push("", outcome.migrationNotes);
                }
                if (outcome.syncFailed) {
                    lines.push(`error: ${outcome.syncError}`);
                    return emitSuccess("init", usageRoots, { text: lines.join("\n"), isError: true }, "SyncError", outcome.syncError);
                }
                return emitSuccess("init", usageRoots, { text: lines.join("\n") });
            }
            case "summary": {
                const roots = requireProjectRoots(cwd);
                usageRoots = roots;
                const includeQueue = optBool(rawArgs, "include_queue") ?? false;
                const extraCwds = optStringArray(rawArgs, "extra_cwds", "extra_cwds must be a list of directory paths") ?? [];
                usageMeta.include_queue = includeQueue;
                const allRoots = [roots];
                const seenSimRoots = new Set([roots.simRoot]);
                for (const extra of extraCwds) {
                    if (!extra.trim())
                        continue;
                    const extraRoots = requireProjectRoots(path.resolve(cwd, extra));
                    if (!seenSimRoots.has(extraRoots.simRoot)) {
                        seenSimRoots.add(extraRoots.simRoot);
                        allRoots.push(extraRoots);
                    }
                }
                if (allRoots.length === 1) {
                    const res = executeSummary({ simRoot: roots.simRoot, includeQueue });
                    usageMeta.mode = res.mode;
                    usageMeta.chars = res.chars;
                    usageMeta.budget = res.budget;
                    usageMeta.shown_ids = res.shownIds;
                    return emitSuccess("summary", roots, { text: res.text.trimEnd() });
                }
                const multi = executeMultiSummary({
                    simRoots: allRoots.map((r) => r.simRoot),
                    includeQueue,
                });
                const primary = multi.workspaces[0];
                usageMeta.mode = primary.mode;
                usageMeta.chars = primary.chars;
                usageMeta.budget = primary.budget;
                usageMeta.shown_ids = primary.shownIds;
                recordExtraSummaryUsage(allRoots, multi.workspaces, channel, includeQueue, Date.now() - startMs);
                return emitSuccess("summary", roots, { text: multi.text.trimEnd() });
            }
            case "record": {
                const roots = requireProjectRoots(cwd);
                usageRoots = roots;
                const { simRoot, worktreeRoot } = roots;
                const rawId = optNonEmptyString(rawArgs, "id");
                const promote = optBool(rawArgs, "promote") ?? false;
                const dismiss = optBool(rawArgs, "dismiss") ?? false;
                const continueOp = optBool(rawArgs, "continue") ?? false;
                const onPushedRaw = optString(rawArgs, "on_pushed");
                if (onPushedRaw !== undefined && !ON_PUSHED_MODES.includes(onPushedRaw)) {
                    throw new SimError(`on_pushed must be one of ${ON_PUSHED_MODES.join(", ")}`);
                }
                const onPushed = onPushedRaw;
                if (promote && dismiss) {
                    throw new SimError("cannot combine 'promote: true' with 'dismiss: true'");
                }
                if (continueOp && onPushed !== undefined) {
                    throw new SimError("cannot combine 'continue: true' with 'on_pushed'");
                }
                if (rawId !== undefined && isQueueId(rawId)) {
                    for (const key of NEW_ATTEMPT_ONLY_KEYS) {
                        if (rawArgs[key] !== undefined) {
                            throw new SimError(`cannot pass '${key}' when targeting queued entry ${rawId}`);
                        }
                    }
                    if (!promote && !dismiss && !continueOp) {
                        throw new SimError(`pass 'promote: true', 'dismiss: true', or 'continue: true' when targeting queued entry ${rawId}`);
                    }
                    const explicitOverrides = extractPromoteOverrides(rawArgs);
                    const res = continueOp
                        ? await executePromoteContinue({
                            simRoot,
                            callingWorktreeRoot: worktreeRoot,
                            qid: rawId,
                            dismiss,
                            overrides: explicitOverrides,
                            style: MCP_PROMOTE_STYLE,
                        })
                        : dismiss
                            ? await executePromoteDismiss({ simRoot, callingWorktreeRoot: worktreeRoot, qid: rawId, onPushed })
                            : await executePromoteAccept({
                                simRoot,
                                callingWorktreeRoot: worktreeRoot,
                                qid: rawId,
                                onPushed,
                                overrides: explicitOverrides,
                                style: MCP_PROMOTE_STYLE,
                            });
                    usageMeta.outcome = res.dismissed ? "dismissed" : "accepted";
                    if (res.logResult) {
                        usageMeta.problem_ids = [res.logResult.problem.id];
                    }
                    const lines = [
                        res.summaryLine,
                        ...res.gitNotes.map((n) => `  git: ${n}`),
                        ...res.warnings.map((w) => `warning: ${w}`),
                    ];
                    return emitSuccess("record", roots, { text: lines.join("\n") });
                }
                if (dismiss) {
                    throw new SimError("'dismiss: true' requires a queued 'id' (Q#)");
                }
                if (continueOp) {
                    throw new SimError("'continue: true' requires a queued 'id' (Q#)");
                }
                if (rawArgs.problem_id !== undefined) {
                    throw new SimError("'problem_id' is only valid when reviewing a queued 'id' (Q#); pass 'id: \"P#\"' directly");
                }
                if (!promote && onPushed !== undefined) {
                    throw new SimError("'on_pushed' requires 'promote: true' or 'dismiss: true'");
                }
                const pid = rawId;
                const name = optNonEmptyString(rawArgs, "name");
                const what = reqString(rawArgs, "what");
                const predicted = optString(rawArgs, "predicted");
                const observed = optString(rawArgs, "observed");
                const verdict = optString(rawArgs, "verdict");
                if (verdict !== undefined && !isVerdict(verdict)) {
                    throw new SimError(`'verdict' must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(verdict)}`);
                }
                const reverted = optBool(rawArgs, "reverted");
                const files = optStringArray(rawArgs, "files") ?? [];
                const evidence = optStringArray(rawArgs, "evidence") ?? [];
                const commits = optStringArray(rawArgs, "commits") ?? [];
                const timestamp = optString(rawArgs, "timestamp");
                const baseCommit = optString(rawArgs, "base_commit");
                const tipCommit = optString(rawArgs, "tip_commit");
                const backfill = optBool(rawArgs, "backfill") ?? false;
                usageMeta.backfill = backfill;
                const recordOpts = {
                    simRoot,
                    worktreeRoot,
                    pid,
                    name,
                    what,
                    predicted,
                    observed,
                    verdict,
                    reverted,
                    files,
                    evidence,
                    commits,
                    timestamp,
                    baseCommit,
                    tipCommit,
                    backfill,
                };
                if (promote) {
                    const res = await executeRecordOneStep({
                        ...recordOpts,
                        onPushed,
                        style: MCP_PROMOTE_STYLE,
                    });
                    if (res.logResult) {
                        usageMeta.problem_ids = [res.logResult.problem.id];
                    }
                    usageMeta.outcome = "recorded";
                    const lines = [
                        res.summaryLine,
                        ...res.gitNotes.map((n) => `  git: ${n}`),
                        ...res.warnings.map((w) => `warning: ${w}`),
                    ];
                    return emitSuccess("record", roots, { text: lines.join("\n") });
                }
                const res = await executeQueue(recordOpts);
                if (res.item.problem_id) {
                    usageMeta.problem_ids = [res.item.problem_id];
                }
                usageMeta.outcome = "queued";
                const lines = [res.summaryLine, ...res.warnings.map((w) => `warning: ${w}`)];
                return emitSuccess("record", roots, { text: lines.join("\n") });
            }
            case "propose": {
                const roots = requireProjectRoots(cwd);
                usageRoots = roots;
                const { simRoot, worktreeRoot } = roots;
                const statusOnly = optBool(rawArgs, "status") ?? false;
                const rawBatchId = optString(rawArgs, "batch_id");
                const batchId = rawBatchId !== undefined && rawBatchId.trim() ? rawBatchId.trim() : undefined;
                if (statusOnly) {
                    usageMeta.outcome = "status";
                    const res = executeProposeStatus({ simRoot, batchId });
                    return emitSuccess("propose", roots, { text: res.text.trimEnd() });
                }
                if (rawBatchId !== undefined) {
                    throw new SimError("'batch_id' is status-only; pass 'status: true'");
                }
                const goal = optString(rawArgs, "goal");
                if (!goal || !goal.trim()) {
                    throw new SimError("'goal' is required unless 'status' is true");
                }
                const count = optInt(rawArgs, "count");
                const baseline = optString(rawArgs, "baseline");
                const evalCmd = optString(rawArgs, "eval_cmd");
                const setupCmd = optString(rawArgs, "setup_cmd");
                usageMeta.outcome = "prepare";
                const res = await executeProposePrepare({
                    simRoot,
                    callingDir: worktreeRoot,
                    goal,
                    count,
                    baseline,
                    evalCmd,
                    setupCmd,
                });
                return emitSuccess("propose", roots, { text: res.text.trimEnd() });
            }
            case "select": {
                const roots = requireProjectRoots(cwd);
                usageRoots = roots;
                const { simRoot, worktreeRoot } = roots;
                const batchId = optNonEmptyString(rawArgs, "batch_id");
                const winner = optNonEmptyString(rawArgs, "winner");
                const verdict = optString(rawArgs, "verdict");
                const observed = optString(rawArgs, "observed");
                const dismissAll = optBool(rawArgs, "dismiss_all") ?? false;
                let falsified;
                if (rawArgs.falsified !== undefined && rawArgs.falsified !== null) {
                    if (!Array.isArray(rawArgs.falsified)) {
                        throw new SimError("'falsified' must be a list of { id, observed } objects");
                    }
                    falsified = rawArgs.falsified.map((entry, idx) => {
                        if (!isPlainObject(entry)) {
                            throw new SimError(`'falsified[${idx}]' must be an object with 'id' and 'observed'`);
                        }
                        for (const key of Object.keys(entry)) {
                            if (key !== "id" && key !== "observed") {
                                throw new SimError(`unexpected key '${key}' in 'falsified[${idx}]'`);
                            }
                        }
                        if (typeof entry.id !== "string" || !entry.id.trim()) {
                            throw new SimError(`'falsified[${idx}].id' must be a non-empty Q# string`);
                        }
                        if (typeof entry.observed !== "string" || !entry.observed.trim()) {
                            throw new SimError(`'falsified[${idx}].observed' must be a non-empty string`);
                        }
                        return { id: entry.id, observed: entry.observed };
                    });
                }
                const res = await executeSelect({
                    simRoot,
                    callingDir: worktreeRoot,
                    batchId,
                    winner,
                    verdict,
                    observed,
                    dismissAll,
                    falsified,
                    style: MCP_PROMOTE_STYLE,
                });
                const problemIds = [];
                if (res.promoted?.logResult)
                    problemIds.push(res.promoted.logResult.problem.id);
                for (const f of res.falsified) {
                    if (f.logResult)
                        problemIds.push(f.logResult.problem.id);
                }
                if (problemIds.length > 0)
                    usageMeta.problem_ids = problemIds;
                usageMeta.outcome = res.promoted ? "selected" : "dismissed_all";
                return emitSuccess("select", roots, { text: res.text.trimEnd() });
            }
            case "find": {
                const roots = requireProjectRoots(cwd);
                usageRoots = roots;
                const rawId = optString(rawArgs, "id");
                const query = optString(rawArgs, "query") ?? "";
                const verdicts = [...(optStringArray(rawArgs, "verdicts") ?? [])];
                const includeArchived = optBool(rawArgs, "include_archived") ?? false;
                if (rawId !== undefined) {
                    usageMeta.find_mode = "id";
                    usageMeta.lookup_ids = rawId
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean);
                    if (query.trim() || verdicts.length > 0) {
                        throw new SimError("cannot combine 'id' lookup with 'query' or 'verdicts'");
                    }
                    const res = executeFind({ simRoot: roots.simRoot, ids: [rawId] });
                    if (res.mode === "id") {
                        usageMeta.lookup_ids = res.lookupIds;
                        usageMeta.match_count = res.matchCount;
                    }
                    return emitSuccess("find", roots, { text: res.text.trimEnd() });
                }
                usageMeta.find_mode = "search";
                if (query.trim())
                    usageMeta.query = query;
                const res = executeFind({ simRoot: roots.simRoot, query, verdicts, includeArchived });
                if (res.mode === "search") {
                    usageMeta.matched_ids = res.matchedIds;
                    usageMeta.match_count = res.matchCount;
                }
                return emitSuccess("find", roots, { text: res.text.trimEnd() });
            }
            case "archive": {
                const roots = requireProjectRoots(cwd);
                usageRoots = roots;
                const pid = reqString(rawArgs, "id");
                const archived = optBool(rawArgs, "archived") ?? true;
                const res = await executeArchive({ simRoot: roots.simRoot, id: pid, archived });
                usageMeta.problem_ids = [res.problem.id];
                usageMeta.outcome = res.state;
                const msg = res.changed ? `${res.problem.id}: ${res.state}` : `${res.problem.id}: already ${res.state}`;
                const lines = res.gitNote ? [msg, `  git: ${res.gitNote}`] : [msg];
                return emitSuccess("archive", roots, { text: lines.join("\n") });
            }
            case "consolidate": {
                const roots = requireProjectRoots(cwd);
                usageRoots = roots;
                const sources = optStringArray(rawArgs, "sources");
                if (!sources || sources.length === 0) {
                    throw new SimError("'sources' is required and must contain at least one problem ID");
                }
                const name = reqString(rawArgs, "name");
                const res = await executeConsolidate({ simRoot: roots.simRoot, sources, name });
                usageMeta.problem_ids = [...res.sources, res.created.id];
                usageMeta.outcome = "consolidated";
                const lines = res.gitNote ? [res.summaryLine, `  git: ${res.gitNote}`] : [res.summaryLine];
                return emitSuccess("consolidate", roots, { text: lines.join("\n") });
            }
            case "check_tools": {
                const roots = requireProjectRoots(cwd);
                usageRoots = roots;
                const { simRoot, worktreeRoot } = roots;
                const promote = optBool(rawArgs, "promote") ?? false;
                const dismiss = optBool(rawArgs, "dismiss") ?? false;
                const skill = optNonEmptyString(rawArgs, "skill");
                const strict = optBool(rawArgs, "strict") ?? false;
                if (promote && dismiss) {
                    throw new SimError("cannot combine 'promote: true' with 'dismiss: true'");
                }
                if (dismiss && !skill) {
                    throw new SimError("pass 'skill' (<name>) with 'dismiss: true'");
                }
                if (skill !== undefined && !promote && !dismiss) {
                    throw new SimError("'skill' requires 'promote: true' or 'dismiss: true'");
                }
                if (dismiss) {
                    const res = await executeDismissSkill({ simRoot, worktreeRoot, skill: skill });
                    usageMeta.outcome = "skill_dismissed";
                    return emitSuccess("check_tools", roots, { text: res.summaryLine });
                }
                if (promote) {
                    const res = await executePromoteSkills({ simRoot, worktreeRoot, skill, strict });
                    usageMeta.outcome = res.failed ? "skills_failed" : "skills_promoted";
                    return emitSuccess("check_tools", roots, { text: res.text, isError: res.failed }, res.failed ? "CheckToolsFailed" : undefined, res.failed ? res.text : undefined);
                }
                const res = executeCheckTools({ simRoot, worktreeRoot, staged: false, strict });
                usageMeta.outcome = res.failed ? "failed" : "ok";
                return emitSuccess("check_tools", roots, { text: res.text, isError: res.failed }, res.failed ? "CheckToolsFailed" : undefined, res.failed ? res.text : undefined);
            }
        }
    }
    catch (err) {
        if (isUsageToolName(toolName)) {
            let roots = usageRoots;
            if (!roots && resolvedCwd) {
                try {
                    roots = resolveSimRoots(resolvedCwd);
                }
                catch {
                    roots = null;
                }
            }
            if (roots) {
                const info = extractErrorInfo(err);
                recordUsageEvent(roots.simRoot, buildUsageEvent({
                    tool: toolName,
                    channel,
                    ok: false,
                    durationMs: Date.now() - startMs,
                    linkedWorktree: roots.worktreeRoot !== roots.simRoot,
                    errorCode: info.error_code,
                    error: info.error,
                    meta: usageMeta,
                }));
            }
        }
        const message = err instanceof Error ? err.message : String(err);
        return { text: `error: ${message}`, isError: true };
    }
}
