import { executeInit } from "../app/init.js";
import { executeArchive, executeConsolidate } from "../app/ledger-ops.js";
import { executeProposePrepare, executeProposeStatus, executeSelect, } from "../app/propose.js";
import { executeCheckTools, executeFind, executeSummary } from "../app/query.js";
import { executeDismissSkill, executePromoteAccept, executePromoteContinue, executePromoteDismiss, executePromoteSkills, executeQueue, } from "../app/queue-promote.js";
import { CONFIG_FILE, SIM_DIR, TOOL_GATE_MODES, VCS_MODES, } from "../config.js";
import { SimError } from "../core/errors.js";
import { isPlainObject } from "../core/utils.js";
import { ON_PUSHED_MODES } from "../git/types.js";
import { LEDGER_FILE } from "../ledger/store.js";
import { PROPOSE_ACTIONS } from "../proposals.js";
import { optBool, optInt, optNonEmptyString, optString, optStringArray, rejectUnknownKeys, reqString, requireProjectRoot, requireProjectRoots, resolveStartCwd, } from "./args.js";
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
    const what = optString(rawArgs, "what");
    const predicted = optString(rawArgs, "predicted");
    const observed = optString(rawArgs, "observed");
    const verdict = optString(rawArgs, "verdict");
    const reverted = optBool(rawArgs, "reverted");
    const reopen = optBool(rawArgs, "reopen");
    const files = optStringArray(rawArgs, "files");
    const evidence = optStringArray(rawArgs, "evidence");
    const tags = optStringArray(rawArgs, "tags");
    const harness = optString(rawArgs, "harness");
    const model = optString(rawArgs, "model");
    const timestamp = optString(rawArgs, "timestamp");
    return {
        ...(overridePid !== undefined ? { problem_id: overridePid } : {}),
        ...(overrideName !== undefined ? { name: overrideName } : {}),
        ...(what !== undefined ? { what } : {}),
        ...(predicted !== undefined ? { predicted } : {}),
        ...(observed !== undefined ? { observed } : {}),
        ...(verdict !== undefined ? { verdict } : {}),
        ...(reverted !== undefined ? { reverted } : {}),
        ...(reopen !== undefined ? { reopen } : {}),
        ...(files !== undefined ? { files } : {}),
        ...(evidence !== undefined ? { evidence } : {}),
        ...(tags !== undefined ? { tags } : {}),
        ...(harness !== undefined ? { harness } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(timestamp !== undefined ? { timestamp } : {}),
    };
}
export async function executeSimTool(toolName, rawArgs, opts = {}) {
    const env = opts.env ?? process.env;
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
        switch (toolDef.name) {
            case "init": {
                const force = optBool(rawArgs, "force") ?? false;
                const shouldInstallHook = optBool(rawArgs, "install_git_hook") ?? false;
                const projectName = optString(rawArgs, "project_name");
                const toolsDir = optString(rawArgs, "tools_dir");
                const skillsDir = optString(rawArgs, "skills_dir");
                const toolGateMode = optString(rawArgs, "tool_gate_mode");
                const toolsIgnore = optStringArray(rawArgs, "tools_ignore", "tools_ignore must be a list of glob strings");
                const budget = optInt(rawArgs, "summary_budget_chars");
                const vcsMode = optString(rawArgs, "vcs_mode");
                const syncTargets = optStringArray(rawArgs, "sync_targets", "sync_targets must be a list of relative file path strings");
                const queueRule = optString(rawArgs, "queue_rule");
                if (toolGateMode !== undefined && !TOOL_GATE_MODES.includes(toolGateMode)) {
                    throw new SimError(`tool_gate_mode must be one of ${TOOL_GATE_MODES.join(", ")}`);
                }
                if (vcsMode !== undefined && !VCS_MODES.includes(vcsMode)) {
                    throw new SimError(`vcs_mode must be one of ${VCS_MODES.join(", ")}`);
                }
                const outcome = await executeInit({
                    root: cwd,
                    force,
                    installGitHook: shouldInstallHook,
                    createDir: true,
                    validateExistingLedger: false,
                    defaultProjectNameFallback: "project",
                    worktreeLabel: "'init'",
                    patch: {
                        ...(projectName !== undefined ? { projectName } : {}),
                        ...(toolsDir !== undefined ? { toolsDir } : {}),
                        ...(skillsDir !== undefined ? { skillsDir } : {}),
                        ...(toolGateMode !== undefined ? { toolGateMode: toolGateMode } : {}),
                        ...(toolsIgnore !== undefined ? { toolsIgnore } : {}),
                        ...(budget !== undefined ? { summaryBudgetChars: budget } : {}),
                        ...(vcsMode !== undefined ? { vcsMode: vcsMode } : {}),
                        ...(syncTargets !== undefined ? { syncTargets } : {}),
                        ...(queueRule !== undefined ? { queueRule } : {}),
                    },
                });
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
                    return { text: lines.join("\n"), isError: true };
                }
                return { text: lines.join("\n") };
            }
            case "summary": {
                const root = requireProjectRoot(cwd);
                const tags = optStringArray(rawArgs, "tags") ?? [];
                const budget = optInt(rawArgs, "budget");
                const includeQueue = optBool(rawArgs, "include_queue") ?? false;
                const res = executeSummary({ simRoot: root, tags, budget, includeQueue });
                return { text: res.text.trimEnd() };
            }
            case "queue": {
                const { simRoot, worktreeRoot } = requireProjectRoots(cwd);
                const pid = optNonEmptyString(rawArgs, "id");
                const name = optNonEmptyString(rawArgs, "name");
                const what = reqString(rawArgs, "what");
                const predicted = optString(rawArgs, "predicted");
                const observed = optString(rawArgs, "observed");
                const verdict = optString(rawArgs, "verdict");
                const reverted = optBool(rawArgs, "reverted");
                const reopen = optBool(rawArgs, "reopen") ?? false;
                const files = optStringArray(rawArgs, "files") ?? [];
                const evidence = optStringArray(rawArgs, "evidence") ?? [];
                const tags = optStringArray(rawArgs, "tags") ?? [];
                const harness = optString(rawArgs, "harness") ?? env.SIM_HARNESS ?? "";
                const model = optString(rawArgs, "model") ?? env.SIM_MODEL ?? "";
                const timestamp = optString(rawArgs, "timestamp");
                const baseCommit = optString(rawArgs, "base_commit");
                const tipCommit = optString(rawArgs, "tip_commit");
                const backfill = optBool(rawArgs, "backfill") ?? false;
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
                    reopen,
                    files,
                    evidence,
                    tags,
                    harness,
                    model,
                    timestamp,
                    baseCommit,
                    tipCommit,
                    backfill,
                    env,
                });
                const lines = [res.summaryLine, ...res.warnings.map((w) => `warning: ${w}`)];
                return { text: lines.join("\n") };
            }
            case "promote": {
                const { simRoot, worktreeRoot } = requireProjectRoots(cwd);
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
                    throw new SimError("pass 'id' (Q#), 'skills: true', or 'skill' (<stem>) to promote or dismiss");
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
                            env,
                            style: MCP_PROMOTE_STYLE,
                        })
                        : dismiss
                            ? await executePromoteDismiss({ simRoot, qid, onPushed })
                            : await executePromoteAccept({
                                simRoot,
                                qid,
                                onPushed,
                                overrides: explicitOverrides,
                                env,
                                style: MCP_PROMOTE_STYLE,
                            });
                    const lines = [
                        res.summaryLine,
                        ...res.gitNotes.map((n) => `  git: ${n}`),
                        ...res.warnings.map((w) => `warning: ${w}`),
                    ];
                    return { text: lines.join("\n") };
                }
                if (dismiss) {
                    if (!skill) {
                        throw new SimError("pass 'skill' (<stem>) with dismiss=true (cannot bulk-dismiss with skills=true)");
                    }
                    const res = await executeDismissSkill({ simRoot, worktreeRoot, skill });
                    return { text: res.summaryLine };
                }
                const strict = optBool(rawArgs, "strict") ?? false;
                const asJson = optBool(rawArgs, "json") ?? false;
                const res = await executePromoteSkills({ simRoot, worktreeRoot, skill, strict });
                return {
                    text: asJson ? JSON.stringify(res.json, null, 2) : res.text,
                    isError: res.failed,
                };
            }
            case "propose": {
                const { simRoot, worktreeRoot } = requireProjectRoots(cwd);
                const actionRaw = optString(rawArgs, "action") ?? "prepare";
                if (!PROPOSE_ACTIONS.includes(actionRaw)) {
                    throw new SimError(`'action' must be one of ${PROPOSE_ACTIONS.join(", ")}`);
                }
                const action = actionRaw;
                const goal = optString(rawArgs, "goal");
                const count = optInt(rawArgs, "count");
                const baseDir = optNonEmptyString(rawArgs, "base_dir");
                const baseline = optString(rawArgs, "baseline");
                const evalCmd = optString(rawArgs, "eval_cmd");
                const setupCmd = optString(rawArgs, "setup_cmd");
                const batchId = optNonEmptyString(rawArgs, "batch_id");
                const asJson = optBool(rawArgs, "json") ?? false;
                if (action === "prepare") {
                    if (batchId !== undefined) {
                        throw new SimError("cannot pass 'batch_id' with action 'prepare'");
                    }
                    if (!goal || !goal.trim()) {
                        throw new SimError("'goal' is required for action 'prepare'");
                    }
                    const res = await executeProposePrepare({
                        simRoot,
                        callingDir: worktreeRoot,
                        goal,
                        count,
                        baseDir,
                        baseline,
                        evalCmd,
                        setupCmd,
                    });
                    return { text: asJson ? JSON.stringify(res.json, null, 2) : res.text.trimEnd() };
                }
                const prepareOnly = [
                    goal !== undefined ? "goal" : null,
                    count !== undefined ? "count" : null,
                    baseDir !== undefined ? "base_dir" : null,
                    baseline !== undefined ? "baseline" : null,
                    evalCmd !== undefined ? "eval_cmd" : null,
                    setupCmd !== undefined ? "setup_cmd" : null,
                ].filter(Boolean);
                if (prepareOnly.length > 0) {
                    throw new SimError(`cannot pass ${prepareOnly.join(", ")} with action '${action}'`);
                }
                const res = executeProposeStatus({ simRoot, batchId });
                return { text: asJson ? JSON.stringify(res.json, null, 2) : res.text.trimEnd() };
            }
            case "select": {
                const { simRoot, worktreeRoot } = requireProjectRoots(cwd);
                const batchId = optNonEmptyString(rawArgs, "batch_id");
                const winner = optNonEmptyString(rawArgs, "winner");
                const verdict = optString(rawArgs, "verdict");
                const observed = optString(rawArgs, "observed");
                const dismissAll = optBool(rawArgs, "dismiss_all") ?? false;
                const asJson = optBool(rawArgs, "json") ?? false;
                let falsified;
                if (rawArgs.falsified !== undefined) {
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
                    env,
                    style: MCP_PROMOTE_STYLE,
                });
                return { text: asJson ? JSON.stringify(res.json, null, 2) : res.text.trimEnd() };
            }
            case "find": {
                const root = requireProjectRoot(cwd);
                const rawId = optString(rawArgs, "id");
                const query = optString(rawArgs, "query") ?? "";
                const tags = optStringArray(rawArgs, "tags") ?? [];
                const verdicts = [...(optStringArray(rawArgs, "verdicts") ?? [])];
                const includeArchived = optBool(rawArgs, "include_archived") ?? false;
                const asJson = optBool(rawArgs, "json") ?? false;
                if (rawId !== undefined) {
                    if (query.trim() || tags.length > 0 || verdicts.length > 0) {
                        throw new SimError("cannot combine 'id' lookup with 'query', 'tags', or 'verdicts'");
                    }
                    const res = executeFind({ simRoot: root, ids: [rawId] });
                    if (asJson) {
                        return { text: JSON.stringify(res.json, null, 2) };
                    }
                    return { text: res.text.trimEnd() };
                }
                const res = executeFind({ simRoot: root, query, tags, verdicts, includeArchived });
                if (asJson) {
                    return { text: JSON.stringify(res.json, null, 2) };
                }
                return { text: res.text.trimEnd() };
            }
            case "archive": {
                const root = requireProjectRoot(cwd);
                const pid = reqString(rawArgs, "id");
                const archived = optBool(rawArgs, "archived") ?? true;
                const res = await executeArchive({ simRoot: root, id: pid, archived });
                const msg = res.changed ? `${res.problem.id}: ${res.state}` : `${res.problem.id}: already ${res.state}`;
                const lines = res.gitNote ? [msg, `  git: ${res.gitNote}`] : [msg];
                return { text: lines.join("\n") };
            }
            case "consolidate": {
                const root = requireProjectRoot(cwd);
                const sources = optStringArray(rawArgs, "sources");
                if (!sources || sources.length === 0) {
                    throw new SimError("'sources' is required and must contain at least one problem ID");
                }
                const name = reqString(rawArgs, "name");
                const tags = optStringArray(rawArgs, "tags") ?? [];
                const res = await executeConsolidate({ simRoot: root, sources, name, tags });
                const lines = res.gitNote ? [res.summaryLine, `  git: ${res.gitNote}`] : [res.summaryLine];
                return { text: lines.join("\n") };
            }
            case "check_tools": {
                const { simRoot, worktreeRoot } = requireProjectRoots(cwd);
                const staged = optBool(rawArgs, "staged") ?? false;
                const strict = optBool(rawArgs, "strict") ?? false;
                const asJson = optBool(rawArgs, "json") ?? false;
                const res = executeCheckTools({ simRoot, worktreeRoot, staged, strict });
                return {
                    text: asJson ? JSON.stringify(res.json, null, 2) : res.text,
                    isError: res.failed,
                };
            }
        }
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { text: `error: ${message}`, isError: true };
    }
}
