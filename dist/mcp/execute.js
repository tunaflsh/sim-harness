import { executeInit } from "../app/init.js";
import { executeArchive, executeConsolidate } from "../app/ledger-ops.js";
import { executeProposePrepare, executeProposeStatus, executeSelect, } from "../app/propose.js";
import { executeCheckTools, executeFind, executeSummary } from "../app/query.js";
import { executeDismissSkill, executePromoteAccept, executePromoteContinue, executePromoteDismiss, executePromoteSkills, executeQueue, } from "../app/queue-promote.js";
import { CONFIG_FILE, resolveSimRoots, SIM_DIR, TOOL_GATE_MODES, VCS_MODES, } from "../config.js";
import { SimError } from "../core/errors.js";
import { isPlainObject } from "../core/utils.js";
import { ON_PUSHED_MODES } from "../git/types.js";
import { LEDGER_FILE } from "../ledger/store.js";
import { isVerdict, VERDICTS } from "../ledger/types.js";
import { buildUsageEvent, extractErrorInfo, isUsageToolName, recordUsageEvent, } from "../usage/store.js";
import { optBool, optInt, optNonEmptyString, optString, optStringArray, rejectUnknownKeys, reqString, requireProjectRoots, resolveStartCwd, } from "./args.js";
import { SIM_TOOL_NAMES, TOOL_BY_NAME } from "./schemas.js";
const MCP_PROMOTE_STYLE = {
    observedLabel: "'observed'",
    verdictLabel: "'verdict'",
    rerunPromoteHint: (id) => `\`promote\` for ${id} without \`continue: true\``,
};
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
    const tags = optStringArray(rawArgs, "tags");
    return {
        ...(overridePid !== undefined ? { problem_id: overridePid } : {}),
        ...(overrideName !== undefined ? { name: overrideName } : {}),
        ...(observed !== undefined ? { observed } : {}),
        ...(verdict !== undefined ? { verdict } : {}),
        ...(reverted !== undefined ? { reverted } : {}),
        ...(tags !== undefined ? { tags } : {}),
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
                for (const w of outcome.warnings) {
                    lines.push(`warning: ${w}`);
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
                const tags = optStringArray(rawArgs, "tags") ?? [];
                const includeQueue = optBool(rawArgs, "include_queue") ?? false;
                usageMeta.include_queue = includeQueue;
                if (tags.length > 0)
                    usageMeta.tags = tags;
                const res = executeSummary({ simRoot: roots.simRoot, tags, includeQueue });
                usageMeta.mode = res.mode;
                usageMeta.chars = res.chars;
                usageMeta.budget = res.budget;
                usageMeta.shown_ids = res.shownIds;
                return emitSuccess("summary", roots, { text: res.text.trimEnd() });
            }
            case "queue": {
                const roots = requireProjectRoots(cwd);
                usageRoots = roots;
                const { simRoot, worktreeRoot } = roots;
                const pid = optNonEmptyString(rawArgs, "id");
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
                const tags = optStringArray(rawArgs, "tags") ?? [];
                const timestamp = optString(rawArgs, "timestamp");
                const baseCommit = optString(rawArgs, "base_commit");
                const tipCommit = optString(rawArgs, "tip_commit");
                const backfill = optBool(rawArgs, "backfill") ?? false;
                usageMeta.backfill = backfill;
                const res = await executeQueue({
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
                    tags,
                    timestamp,
                    baseCommit,
                    tipCommit,
                    backfill,
                });
                if (res.item.problem_id) {
                    usageMeta.problem_ids = [res.item.problem_id];
                }
                usageMeta.outcome = "queued";
                const lines = [res.summaryLine, ...res.warnings.map((w) => `warning: ${w}`)];
                return emitSuccess("queue", roots, { text: lines.join("\n") });
            }
            case "promote": {
                const roots = requireProjectRoots(cwd);
                usageRoots = roots;
                const { simRoot, worktreeRoot } = roots;
                const qid = optNonEmptyString(rawArgs, "id");
                const skillsAll = optBool(rawArgs, "skills") ?? false;
                const skill = optNonEmptyString(rawArgs, "skill");
                const dismiss = optBool(rawArgs, "dismiss") ?? false;
                const continueOp = optBool(rawArgs, "continue") ?? false;
                const onPushedRaw = optString(rawArgs, "on_pushed");
                if (onPushedRaw !== undefined && !ON_PUSHED_MODES.includes(onPushedRaw)) {
                    throw new SimError(`on_pushed must be one of ${ON_PUSHED_MODES.join(", ")}`);
                }
                const onPushed = onPushedRaw;
                const hasQueueTarget = qid !== undefined;
                const hasSkillTarget = skillsAll || skill !== undefined;
                if (!hasQueueTarget && !hasSkillTarget) {
                    throw new SimError("pass 'id' (Q#), 'skills: true', or 'skill' (<name>) to promote or dismiss");
                }
                if (hasQueueTarget && hasSkillTarget) {
                    throw new SimError("cannot combine queue 'id' with 'skills'/'skill' in one promote call");
                }
                if (skillsAll && skill !== undefined) {
                    throw new SimError("pass either 'skills: true' or 'skill', not both");
                }
                if (continueOp && hasSkillTarget) {
                    throw new SimError("cannot combine 'continue: true' with 'skills'/'skill'");
                }
                if (continueOp && onPushed !== undefined) {
                    throw new SimError("cannot combine 'continue: true' with 'on_pushed'");
                }
                if (hasQueueTarget) {
                    const explicitOverrides = extractPromoteOverrides(rawArgs);
                    const res = continueOp
                        ? await executePromoteContinue({
                            simRoot,
                            qid,
                            dismiss,
                            overrides: explicitOverrides,
                            style: MCP_PROMOTE_STYLE,
                        })
                        : dismiss
                            ? await executePromoteDismiss({ simRoot, qid, onPushed })
                            : await executePromoteAccept({
                                simRoot,
                                qid,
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
                    return emitSuccess("promote", roots, { text: lines.join("\n") });
                }
                if (dismiss) {
                    if (!skill) {
                        throw new SimError("pass 'skill' (<name>) with dismiss=true (cannot bulk-dismiss with skills=true)");
                    }
                    const res = await executeDismissSkill({ simRoot, worktreeRoot, skill });
                    usageMeta.outcome = "skill_dismissed";
                    return emitSuccess("promote", roots, { text: res.summaryLine });
                }
                const strict = optBool(rawArgs, "strict") ?? false;
                const res = await executePromoteSkills({ simRoot, worktreeRoot, skill, strict });
                usageMeta.outcome = res.failed ? "skills_failed" : "skills_promoted";
                return emitSuccess("promote", roots, { text: res.text, isError: res.failed }, res.failed ? "CheckToolsFailed" : undefined, res.failed ? res.text : undefined);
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
                const tags = optStringArray(rawArgs, "tags") ?? [];
                const verdicts = [...(optStringArray(rawArgs, "verdicts") ?? [])];
                const includeArchived = optBool(rawArgs, "include_archived") ?? false;
                if (rawId !== undefined) {
                    usageMeta.find_mode = "id";
                    usageMeta.lookup_ids = rawId
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean);
                    if (query.trim() || tags.length > 0 || verdicts.length > 0) {
                        throw new SimError("cannot combine 'id' lookup with 'query', 'tags', or 'verdicts'");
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
                if (tags.length > 0)
                    usageMeta.tags = tags;
                const res = executeFind({ simRoot: roots.simRoot, query, tags, verdicts, includeArchived });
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
                const tags = optStringArray(rawArgs, "tags") ?? [];
                const res = await executeConsolidate({ simRoot: roots.simRoot, sources, name, tags });
                usageMeta.problem_ids = [...res.sources, res.created.id];
                usageMeta.outcome = "consolidated";
                const lines = res.gitNote ? [res.summaryLine, `  git: ${res.gitNote}`] : [res.summaryLine];
                return emitSuccess("consolidate", roots, { text: lines.join("\n") });
            }
            case "check_tools": {
                const roots = requireProjectRoots(cwd);
                usageRoots = roots;
                const { simRoot, worktreeRoot } = roots;
                const strict = optBool(rawArgs, "strict") ?? false;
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
