#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { applyPromoteGitAction, CONFIG_FILE, continuePromoteGitAction, defaultConfig, detectGitWorktree, isInitialized, LEDGER_FILE, ledgerPath, loadConfig, PromoteConflictError, resolveQueueGitProvenance, resolveSimRoots, SIM_DIR, SimError, TOOL_GATE_MODES, validateConfig, VCS_MODES, VERSION, withProjectLock, writeConfig, } from "./config.js";
import { consolidateProblems, find, getProblem, loadLedger, logAttempt, newLedger, renderFind, renderShow, renderSummary, resolveId, saveLedger, setArchived, VERDICTS, } from "./ledger.js";
import { applyQueueRemap, canonicalQueueId, enqueueAttempt, getQueueItem, isQueueId, loadQueue, removeQueueItem, renderQueueShow, renderQueueSummary, saveQueue, } from "./queue.js";
import { configureVcs, contextWarnings, installGitHook, syncAll, SyncError } from "./sync.js";
import { checkTools, dismissSkillDraft, formatToolReport } from "./tool-gate.js";
export const SIM_TOOL_NAMES = [
    "summary",
    "find",
    "check_tools",
    "queue",
    "promote",
    "archive",
    "consolidate",
    "init",
];
export const READ_ONLY_SIM_TOOLS = new Set([
    "summary",
    "find",
    "check_tools",
]);
const CWD_PROP = {
    type: "string",
    description: "Workspace/project directory.",
};
export const SIM_TOOL_DEFINITIONS = [
    {
        name: "summary",
        description: "Pull the SIM experiment briefing of accepted entries (full within budget, or a 1-line index when over budget). " +
            "Call at task start and after compaction. Pending Q# queue items are hidden by default; coordinators pass include_queue=true to review them.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                tags: {
                    type: "array",
                    items: { type: "string" },
                    description: "Filter briefing to problems carrying all specified tags (case-insensitive).",
                },
                budget: { type: "integer", description: "Char budget override before switching to a 1-line index." },
                include_queue: {
                    type: "boolean",
                    description: "Coordinator option: include pending Q# queue entries awaiting review or feedback (default false).",
                },
            },
            required: ["cwd"],
        },
    },
    {
        name: "find",
        description: "Search accepted SIM problems and attempts, OR pass id (P# or Q#, or comma-separated e.g. \"P1,P3\") " +
            "for exact full details (attempt history, files, evidence paths, provenance, and lineage).",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: {
                    type: "string",
                    description: 'Exact problem or queue ID (P# or Q#), or comma-separated IDs (e.g. "P1,P3") returning full details. Cannot be combined with query/tags/verdicts.',
                },
                query: { type: "string", description: "Space-separated search terms (all terms must match)." },
                tags: {
                    type: "array",
                    items: { type: "string" },
                    description: "Filter to problems carrying all specified tags (case-insensitive).",
                },
                verdicts: {
                    type: "array",
                    items: { type: "string", enum: [...VERDICTS] },
                    description: "Filter to attempts matching any of these verdicts.",
                },
                include_archived: { type: "boolean", description: "Include archived problems in search results." },
                json: { type: "boolean", description: "Return JSON output." },
            },
            required: ["cwd"],
        },
    },
    {
        name: "check_tools",
        description: "Read-only check verifying executable/script tools and tool subdirectories in tools_dir (excluding docs, data, and hidden files) " +
            "each have a matching <skills_dir>/<stem>/SKILL.md with valid YAML frontmatter (name matching <stem> and non-empty description), " +
            "and reporting pending, invalid, or orphan drafts in .sim/skill-drafts/<stem>.md.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                staged: { type: "boolean", description: "Inspect only staged files under tools_dir." },
                strict: { type: "boolean", description: "Fail on undocumented tools even in warn/off mode." },
                json: { type: "boolean", description: "Return JSON output." },
            },
            required: ["cwd"],
        },
    },
    {
        name: "queue",
        description: "Queue a candidate SIM attempt (Q#) for coordinator review or delayed feedback. All new attempts enter via queue " +
            "(omit observed/verdict if awaiting delayed feedback) and are later accepted into .sim/ledger.json or dismissed via promote. " +
            "Pass either id (existing P#) or name (not both).",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: { type: "string", description: "Existing problem ID (P#). Pass either id or name (not both)." },
                name: { type: "string", description: "Problem title for a new or normalized-match problem. Pass either id or name (not both)." },
                what: { type: "string", description: "What was tried and why (1-2 sentences)." },
                predicted: { type: "string", description: "Predicted outcome (recommended when awaiting delayed feedback)." },
                observed: { type: "string", description: "Optional observed outcome if already tested locally." },
                verdict: { type: "string", enum: [...VERDICTS], description: "Optional suggested verdict if already tested locally." },
                reverted: { type: "boolean", description: "Whether changes were reverted." },
                reopen: { type: "boolean", description: "Request reopening an archived problem on promotion." },
                files: { type: "array", items: { type: "string" }, description: "Repo-relative modified or inspected file paths." },
                evidence: {
                    type: "array",
                    items: { type: "string" },
                    description: "Repo-relative paths to logs, diffs, or captures.",
                },
                tags: { type: "array", items: { type: "string" }, description: "Tags to attach on promotion." },
                harness: { type: "string", description: "Optional harness audit tag (falls back to SIM_HARNESS env var)." },
                model: { type: "string", description: "Optional model audit tag (falls back to SIM_MODEL env var)." },
                timestamp: { type: "string", description: "Optional ISO-8601 timestamp." },
                base_commit: {
                    type: "string",
                    description: "Optional base commit hash or ref for the change range (auto-chained from the latest pending Q# in the same worktree or worktree fork point, verified as an ancestor of tip_commit with linear non-merge history).",
                },
                tip_commit: {
                    type: "string",
                    description: "Optional tip commit hash or ref for the change range (defaults to current HEAD in Git repos and verified as a valid commit).",
                },
            },
            required: ["cwd", "what"],
        },
    },
    {
        name: "promote",
        description: "Coordinator (or solo agent) selector tool: accept or dismiss queued SIM attempts (Q#) and finalized tool skill drafts in .sim/skill-drafts/<stem>.md. " +
            "Pass id (Q#) to promote a queued attempt into .sim/ledger.json (supplying or overriding observed/verdict as needed) or dismiss it with dismiss=true; " +
            "by default (git=true), promotes cherry-pick unlanded base_commit..tip_commit commits onto primary and clean up unshared linked worktrees/branches, while dismiss or reverted=true drops unshared linked worktrees/branches or excises unpushed commits via git reset --hard / git rebase --onto (remapping later pending Q# commits). " +
            "On cherry-pick or rebase conflict, Q# stays queued with conflict state; resolve conflicts, stage with git add, and call promote with continue=true to finish Git continuation, worktree cleanup, stacked Q# SHA remapping, and ledger update (pass git=false for ledger-only ops). " +
            "Pass skills=true or skill=<stem> to validate and atomically publish drafts to <skills_dir>/<stem>/SKILL.md (or skill=<stem> with dismiss=true to delete a draft).",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: { type: "string", description: "Queued entry ID (Q#) to promote into .sim/ledger.json or dismiss." },
                skills: { type: "boolean", description: "Promote all valid finalized drafts in .sim/skill-drafts/<stem>.md." },
                skill: { type: "string", description: "Single skill draft stem to promote (or delete when dismiss=true)." },
                dismiss: { type: "boolean", description: "Dismiss the specified Q# entry or skill draft instead of promoting." },
                continue: {
                    type: "boolean",
                    description: "For Q# entries: resume an in-progress cherry-pick or rebase conflict after resolving and staging files with git add (finishes git continue, worktree cleanup, stacked Q# SHA remapping, and ledger/queue update).",
                },
                git: {
                    type: "boolean",
                    description: "For Q# entries: manage Git state (default true — cherry-pick/cleanup on accept, drop worktree or excise commits via reset/rebase on dismiss/reverted=true; pass false for ledger-only ops such as historical backfill).",
                },
                problem_id: { type: "string", description: "Override target problem ID (P#) when promoting a Q# entry." },
                name: { type: "string", description: "Override problem title when promoting a Q# entry." },
                what: { type: "string", description: "Override what was tried when promoting a Q# entry." },
                predicted: { type: "string", description: "Override predicted outcome when promoting a Q# entry." },
                observed: { type: "string", description: "Observed outcome (required when promoting a Q# awaiting feedback)." },
                verdict: {
                    type: "string",
                    enum: [...VERDICTS],
                    description: "Final evaluated verdict (required when promoting a Q# awaiting feedback).",
                },
                reverted: { type: "boolean", description: "Override reverted flag when promoting a Q# entry." },
                reopen: { type: "boolean", description: "Unarchive an archived target problem when promoting a Q# entry." },
                files: { type: "array", items: { type: "string" }, description: "Override or append file paths when promoting Q#." },
                evidence: { type: "array", items: { type: "string" }, description: "Override or append evidence paths when promoting Q#." },
                tags: { type: "array", items: { type: "string" }, description: "Extra tags to append when promoting Q#." },
                harness: { type: "string", description: "Override harness tag when promoting Q#." },
                model: { type: "string", description: "Override model tag when promoting Q#." },
                timestamp: { type: "string", description: "Override ISO-8601 timestamp when promoting Q#." },
                strict: { type: "boolean", description: "For skill promotion: fail if undocumented tools remain even in warn/off mode." },
                json: { type: "boolean", description: "For skill promotion: return JSON output." },
            },
            required: ["cwd"],
        },
    },
    {
        name: "archive",
        description: "Coordinator (or solo agent) tool: archive an obsolete or no-longer-applicable problem out of default briefings " +
            "(keep active fixed problems visible unless obsolete), or restore it by passing archived=false.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: { type: "string", description: "Problem ID (P#)." },
                archived: { type: "boolean", description: "True to archive (default), false to unarchive." },
            },
            required: ["cwd", "id"],
        },
    },
    {
        name: "consolidate",
        description: "Coordinator (or solo agent) tool: non-destructively generalize multiple problems or re-scope a single drifted problem into a new active P#. " +
            "Deterministically merges attempts chronologically and unions tags/aka while archiving sources intact with superseded_by pointing to the new ID.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                sources: {
                    type: "array",
                    items: { type: "string" },
                    description: 'One or more source problem IDs (e.g. ["P1", "P3"] or ["P1"] to re-scope) to supersede and archive.',
                },
                name: { type: "string", description: "Generalized or updated problem title for the new active entry." },
                tags: { type: "array", items: { type: "string" }, description: "Optional extra tags to union with source tags." },
            },
            required: ["cwd", "sources", "name"],
        },
    },
    {
        name: "init",
        description: "Create or reconfigure .sim/ (without force, merges passed options into existing .sim/config.json and preserves any existing ledger), " +
            "sync the static pointer block into sync_targets (creating missing files), warn on undocumented tools, and optionally insert a fenced staged pre-commit check into existing POSIX shell hooks.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                project_name: { type: "string", description: "Project name stored in .sim/config.json (default: directory basename)." },
                tools_dir: { type: "string", description: 'Helper scripts directory (default "tools"; "" disables tool check).' },
                skills_dir: { type: "string", description: 'Tool skills directory (default ".agents/skills").' },
                tool_gate_mode: { type: "string", enum: [...TOOL_GATE_MODES], description: "Tool check mode (default enforce)." },
                summary_budget_chars: { type: "integer", description: "Char budget before summary switches to 1-line index (default 16000)." },
                vcs_mode: {
                    type: "string",
                    enum: [...VCS_MODES],
                    description: 'Commit .sim/ ("tracked", default) or exclude via .git/info/exclude without touching .gitignore ("local").',
                },
                sync_targets: {
                    type: "array",
                    items: { type: "string" },
                    description: 'Relative instruction file paths to sync the static pointer block into (default ["AGENTS.md"]).',
                },
                install_git_hook: {
                    type: "boolean",
                    description: "Idempotently insert the staged pre-commit tool check into the repo pre-commit hook (preserves existing POSIX shell hooks; rejects non-shell hooks).",
                },
                force: { type: "boolean", description: "Reset config to defaults (+ passed options); never overwrites ledger." },
            },
            required: ["cwd"],
        },
    },
];
const TOOL_BY_NAME = new Map(SIM_TOOL_DEFINITIONS.map((t) => [t.name, t]));
// --------------------------------------------------------------------------- argument helpers
function isPlainObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function asOptionalString(obj, key) {
    const v = obj[key];
    if (v === undefined || v === null)
        return undefined;
    if (typeof v !== "string") {
        throw new SimError(`'${key}' must be a string`);
    }
    return v;
}
function asRequiredString(obj, key) {
    const v = asOptionalString(obj, key);
    if (v === undefined || !v.trim()) {
        throw new SimError(`'${key}' is required and must be a non-empty string`);
    }
    return v;
}
function asOptionalBoolean(obj, key) {
    const v = obj[key];
    if (v === undefined || v === null)
        return undefined;
    if (typeof v !== "boolean") {
        throw new SimError(`'${key}' must be a boolean`);
    }
    return v;
}
function asOptionalInt(obj, key) {
    const v = obj[key];
    if (v === undefined || v === null)
        return undefined;
    if (typeof v !== "number" || !Number.isInteger(v)) {
        throw new SimError(`'${key}' must be an integer`);
    }
    return v;
}
function asOptionalStringArray(obj, key) {
    const v = obj[key];
    if (v === undefined || v === null)
        return undefined;
    if (typeof v === "string") {
        return v
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
    }
    if (!Array.isArray(v) || !v.every((item) => typeof item === "string")) {
        throw new SimError(`'${key}' must be a list of strings`);
    }
    return [...v];
}
function resolveStartCwd(args, defaultCwd) {
    const raw = asOptionalString(args, "cwd");
    if (raw !== undefined && raw.trim()) {
        return path.resolve(raw);
    }
    if (defaultCwd !== undefined && defaultCwd.trim()) {
        return path.resolve(defaultCwd);
    }
    throw new SimError("'cwd' is required (pass the workspace/project directory)");
}
function requireProjectRoots(cwd) {
    const roots = resolveSimRoots(cwd);
    if (roots === null) {
        throw new SimError(`no ${SIM_DIR}/${CONFIG_FILE} found in ${cwd} or any parent; run 'init' first`);
    }
    return roots;
}
function requireProjectRoot(cwd) {
    return requireProjectRoots(cwd).simRoot;
}
function validateToolKeys(toolDef, rawArgs) {
    const allowed = toolDef.inputSchema.properties;
    const unknown = [];
    for (const key of Object.keys(rawArgs)) {
        if (!(key in allowed)) {
            unknown.push(key);
        }
    }
    if (unknown.length > 0) {
        throw new SimError(`unknown argument(s) for tool '${toolDef.name}': ${unknown.sort().join(", ")}`);
    }
}
// --------------------------------------------------------------------------- tool executor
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
        validateToolKeys(toolDef, rawArgs);
        const cwd = resolveStartCwd(rawArgs, opts.defaultCwd);
        switch (toolDef.name) {
            case "init": {
                const force = asOptionalBoolean(rawArgs, "force") ?? false;
                const shouldInstallHook = asOptionalBoolean(rawArgs, "install_git_hook") ?? false;
                const projectName = asOptionalString(rawArgs, "project_name");
                const toolsDir = asOptionalString(rawArgs, "tools_dir");
                const skillsDir = asOptionalString(rawArgs, "skills_dir");
                const toolGateMode = asOptionalString(rawArgs, "tool_gate_mode");
                const budget = asOptionalInt(rawArgs, "summary_budget_chars");
                const vcsMode = asOptionalString(rawArgs, "vcs_mode");
                const syncTargetsRaw = rawArgs.sync_targets;
                let syncTargets;
                if (syncTargetsRaw !== undefined && syncTargetsRaw !== null) {
                    if (typeof syncTargetsRaw === "string") {
                        syncTargets = syncTargetsRaw
                            .split(",")
                            .map((s) => s.trim())
                            .filter(Boolean);
                    }
                    else if (Array.isArray(syncTargetsRaw) && syncTargetsRaw.every((x) => typeof x === "string")) {
                        syncTargets = [...syncTargetsRaw];
                    }
                    else {
                        throw new SimError("sync_targets must be a list of relative file path strings");
                    }
                }
                const root = cwd;
                fs.mkdirSync(root, { recursive: true });
                const wt = detectGitWorktree(root);
                if (wt?.isLinked) {
                    throw new SimError(`cannot run 'init' inside a linked git worktree (${wt.worktreeTop}); run 'init' in the primary worktree (${wt.primaryTop})`);
                }
                const applyInitArgs = (base) => {
                    const cfg = {
                        ...base,
                        tools_ignore: [...base.tools_ignore],
                        sync_targets: [...base.sync_targets],
                    };
                    if (projectName !== undefined)
                        cfg.project = projectName;
                    if (toolsDir !== undefined)
                        cfg.tools_dir = toolsDir;
                    if (skillsDir !== undefined)
                        cfg.skills_dir = skillsDir;
                    if (toolGateMode !== undefined) {
                        if (!TOOL_GATE_MODES.includes(toolGateMode)) {
                            throw new SimError(`tool_gate_mode must be one of ${TOOL_GATE_MODES.join(", ")}`);
                        }
                        cfg.tool_gate_mode = toolGateMode;
                    }
                    if (budget !== undefined)
                        cfg.summary_budget_chars = budget;
                    if (vcsMode !== undefined) {
                        if (!VCS_MODES.includes(vcsMode)) {
                            throw new SimError(`vcs_mode must be one of ${VCS_MODES.join(", ")}`);
                        }
                        cfg.vcs_mode = vcsMode;
                    }
                    if (syncTargets !== undefined)
                        cfg.sync_targets = syncTargets;
                    return validateConfig(cfg);
                };
                const outcome = await withProjectLock(root, () => {
                    const existing = isInitialized(root) && !force;
                    const base = existing ? loadConfig(root) : defaultConfig(path.basename(root) || "project");
                    const cfg = applyInitArgs(base);
                    const savedCfg = writeConfig(root, cfg);
                    const lpath = ledgerPath(root);
                    let ledgerStatus;
                    if (!fs.existsSync(lpath)) {
                        saveLedger(root, newLedger(savedCfg.project));
                        ledgerStatus = "created";
                    }
                    else {
                        ledgerStatus = "kept existing";
                    }
                    const vcsNotes = configureVcs(root, savedCfg.vcs_mode);
                    let syncResults = [];
                    let syncFailed = false;
                    let syncErrMsg = "";
                    try {
                        syncResults = syncAll(root, savedCfg);
                    }
                    catch (err) {
                        if (err instanceof SyncError && err.results) {
                            syncResults = err.results;
                            syncFailed = true;
                            syncErrMsg = err.message;
                        }
                        else {
                            throw err;
                        }
                    }
                    let hookNote = null;
                    if (shouldInstallHook) {
                        const hookRes = installGitHook(root);
                        hookNote = `pre-commit hook: ${path.relative(root, hookRes.path) || hookRes.path} (${hookRes.status})`;
                    }
                    const warnings = contextWarnings(root, savedCfg);
                    const toolReport = checkTools(root, savedCfg);
                    if (toolReport.enabled && !toolReport.ok) {
                        warnings.push(toolReport.failureMessage());
                    }
                    return { existing, ledgerStatus, vcsNotes, syncResults, syncFailed, syncErrMsg, hookNote, warnings };
                });
                const lines = [
                    `${outcome.existing ? "Reconfigured" : "Initialized"} sim-harness in ${root}`,
                    `  config: ${SIM_DIR}/${CONFIG_FILE}`,
                    `  ledger: ${SIM_DIR}/${LEDGER_FILE} (${outcome.ledgerStatus})`,
                ];
                for (const note of outcome.vcsNotes) {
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
                    lines.push(`error: ${outcome.syncErrMsg}`);
                    return { text: lines.join("\n"), isError: true };
                }
                return { text: lines.join("\n") };
            }
            case "summary": {
                const root = requireProjectRoot(cwd);
                const tags = asOptionalStringArray(rawArgs, "tags") ?? [];
                const budget = asOptionalInt(rawArgs, "budget");
                const includeQueue = asOptionalBoolean(rawArgs, "include_queue") ?? false;
                const cfg = loadConfig(root);
                const ledger = loadLedger(root);
                const pendingLines = includeQueue ? renderQueueSummary(loadQueue(root)) : [];
                return { text: renderSummary(ledger, cfg, { tags, budget, pendingLines }).trimEnd() };
            }
            case "queue": {
                const { simRoot: root, worktreeRoot } = requireProjectRoots(cwd);
                const rawPid = asOptionalString(rawArgs, "id");
                const rawName = asOptionalString(rawArgs, "name");
                const pid = rawPid && rawPid.trim() ? rawPid : undefined;
                const name = rawName && rawName.trim() ? rawName : undefined;
                const what = asRequiredString(rawArgs, "what");
                const predicted = asOptionalString(rawArgs, "predicted");
                const observed = asOptionalString(rawArgs, "observed");
                const verdict = asOptionalString(rawArgs, "verdict");
                const reverted = asOptionalBoolean(rawArgs, "reverted");
                const reopen = asOptionalBoolean(rawArgs, "reopen") ?? false;
                const files = asOptionalStringArray(rawArgs, "files") ?? [];
                const evidence = asOptionalStringArray(rawArgs, "evidence") ?? [];
                const tags = asOptionalStringArray(rawArgs, "tags") ?? [];
                const harness = asOptionalString(rawArgs, "harness") ?? env.SIM_HARNESS ?? "";
                const model = asOptionalString(rawArgs, "model") ?? env.SIM_MODEL ?? "";
                const timestamp = asOptionalString(rawArgs, "timestamp");
                const baseCommit = asOptionalString(rawArgs, "base_commit");
                const tipCommit = asOptionalString(rawArgs, "tip_commit");
                const lines = await withProjectLock(root, () => {
                    if (pid !== undefined) {
                        const ledger = loadLedger(root);
                        resolveId(ledger, pid);
                    }
                    const queue = loadQueue(root);
                    const gitProv = resolveQueueGitProvenance(worktreeRoot, { baseCommit, tipCommit }, queue.items);
                    const res = enqueueAttempt(queue, {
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
                        ...gitProv,
                    });
                    saveQueue(root, queue);
                    const target = res.item.problem_id ? `-> ${res.item.problem_id}` : `new: ${res.item.name}`;
                    const state = res.item.verdict ?? "awaiting feedback";
                    const out = [`Queued ${res.item.id} (${target} | ${state})`];
                    for (const w of res.warnings) {
                        out.push(`warning: ${w}`);
                    }
                    return out;
                });
                return { text: lines.join("\n") };
            }
            case "promote": {
                const { simRoot, worktreeRoot } = requireProjectRoots(cwd);
                const rawQid = asOptionalString(rawArgs, "id");
                const qid = rawQid && rawQid.trim() ? rawQid : undefined;
                const skillsAll = asOptionalBoolean(rawArgs, "skills") ?? false;
                const rawSkill = asOptionalString(rawArgs, "skill");
                const skill = rawSkill && rawSkill.trim() ? rawSkill : undefined;
                const dismiss = asOptionalBoolean(rawArgs, "dismiss") ?? false;
                const continueOp = asOptionalBoolean(rawArgs, "continue") ?? false;
                const useGit = asOptionalBoolean(rawArgs, "git") ?? true;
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
                if (continueOp && !useGit) {
                    throw new SimError("cannot combine 'continue: true' with 'git: false'");
                }
                if (hasQueueTarget) {
                    const canonicalQid = canonicalQueueId(qid);
                    const rawOverridePid = asOptionalString(rawArgs, "problem_id");
                    const rawOverrideName = asOptionalString(rawArgs, "name");
                    const overridePid = rawOverridePid && rawOverridePid.trim() ? rawOverridePid : undefined;
                    const overrideName = rawOverrideName && rawOverrideName.trim() ? rawOverrideName : undefined;
                    if (overridePid && overrideName) {
                        throw new SimError("pass either 'problem_id' or 'name', not both");
                    }
                    const explicitOverrides = {
                        ...(overridePid !== undefined ? { problem_id: overridePid } : {}),
                        ...(overrideName !== undefined ? { name: overrideName } : {}),
                        ...(asOptionalString(rawArgs, "what") !== undefined ? { what: asOptionalString(rawArgs, "what") } : {}),
                        ...(asOptionalString(rawArgs, "predicted") !== undefined
                            ? { predicted: asOptionalString(rawArgs, "predicted") }
                            : {}),
                        ...(asOptionalString(rawArgs, "observed") !== undefined
                            ? { observed: asOptionalString(rawArgs, "observed") }
                            : {}),
                        ...(asOptionalString(rawArgs, "verdict") !== undefined
                            ? { verdict: asOptionalString(rawArgs, "verdict") }
                            : {}),
                        ...(asOptionalBoolean(rawArgs, "reverted") !== undefined
                            ? { reverted: asOptionalBoolean(rawArgs, "reverted") }
                            : {}),
                        ...(asOptionalBoolean(rawArgs, "reopen") !== undefined
                            ? { reopen: asOptionalBoolean(rawArgs, "reopen") }
                            : {}),
                        ...(asOptionalStringArray(rawArgs, "files") !== undefined
                            ? { files: asOptionalStringArray(rawArgs, "files") }
                            : {}),
                        ...(asOptionalStringArray(rawArgs, "evidence") !== undefined
                            ? { evidence: asOptionalStringArray(rawArgs, "evidence") }
                            : {}),
                        ...(asOptionalStringArray(rawArgs, "tags") !== undefined
                            ? { tags: asOptionalStringArray(rawArgs, "tags") }
                            : {}),
                        ...(asOptionalString(rawArgs, "harness") !== undefined
                            ? { harness: asOptionalString(rawArgs, "harness") }
                            : {}),
                        ...(asOptionalString(rawArgs, "model") !== undefined ? { model: asOptionalString(rawArgs, "model") } : {}),
                        ...(asOptionalString(rawArgs, "timestamp") !== undefined
                            ? { timestamp: asOptionalString(rawArgs, "timestamp") }
                            : {}),
                    };
                    const buildLogInput = (item, ov) => {
                        const targetPid = ov.problem_id ?? (ov.name ? undefined : item.problem_id);
                        const targetName = ov.name ?? (ov.problem_id ? undefined : item.name);
                        const what = ov.what !== undefined ? ov.what : item.what;
                        const predicted = ov.predicted !== undefined ? ov.predicted : item.predicted;
                        const observed = ov.observed !== undefined ? ov.observed : item.observed ?? "";
                        const verdict = ov.verdict !== undefined ? ov.verdict : item.verdict ?? "";
                        if (!observed.trim()) {
                            throw new SimError(`'observed' is required to promote ${item.id} (currently awaiting feedback)`);
                        }
                        if (!verdict.trim()) {
                            throw new SimError(`'verdict' is required to promote ${item.id} (currently awaiting feedback)`);
                        }
                        return {
                            pid: targetPid,
                            name: targetName,
                            what,
                            predicted,
                            observed,
                            verdict,
                            reverted: ov.reverted !== undefined ? ov.reverted : item.reverted,
                            reopen: ov.reopen !== undefined ? ov.reopen : Boolean(item.reopen),
                            files: ov.files ? [...item.files, ...ov.files] : item.files,
                            evidence: ov.evidence ? [...item.evidence, ...ov.evidence] : item.evidence,
                            tags: ov.tags ? [...item.tags, ...ov.tags] : item.tags,
                            harness: ov.harness !== undefined ? ov.harness : item.harness || env.SIM_HARNESS || "",
                            model: ov.model !== undefined ? ov.model : item.model || env.SIM_MODEL || "",
                            timestamp: ov.timestamp !== undefined ? ov.timestamp : item.timestamp || undefined,
                        };
                    };
                    if (continueOp) {
                        const lines = await withProjectLock(simRoot, () => {
                            const queue = loadQueue(simRoot);
                            const item = getQueueItem(queue, canonicalQid);
                            const pendingOp = item.pending_git_op;
                            if (!pendingOp) {
                                throw new SimError(`${item.id} has no pending git conflict to continue; run \`promote\` for ${item.id} without \`continue: true\``);
                            }
                            const effectiveDismiss = dismiss || pendingOp.dismiss;
                            const mergedOv = { ...(pendingOp.overrides ?? {}), ...explicitOverrides };
                            // Validate required inputs before continuing git, then load the fresh ledger AFTER git finishes
                            // (so any rebase --autostash of tracked .sim/ledger.json has been popped before we append to it).
                            const logInput = effectiveDismiss ? null : buildLogInput(item, mergedOv);
                            let gitRes;
                            try {
                                gitRes = continuePromoteGitAction({
                                    simRoot,
                                    qid: item.id,
                                    provenance: item,
                                    pendingOp,
                                    otherPending: queue.items.filter((x) => x.id !== item.id),
                                });
                            }
                            catch (err) {
                                if (err instanceof PromoteConflictError) {
                                    item.pending_git_op = {
                                        ...err.pendingGitOp,
                                        dismiss: effectiveDismiss,
                                        ...(Object.keys(mergedOv).length > 0 ? { overrides: mergedOv } : {}),
                                    };
                                    saveQueue(simRoot, queue);
                                }
                                throw err;
                            }
                            if (gitRes.aborted) {
                                delete item.pending_git_op;
                                saveQueue(simRoot, queue);
                                throw new SimError(`${pendingOp.kind} for ${item.id} appears to have been aborted; re-run \`promote\` for ${item.id} without \`continue: true\``);
                            }
                            applyQueueRemap(queue, gitRes.remappedCommits);
                            if (effectiveDismiss) {
                                removeQueueItem(queue, canonicalQid);
                                saveQueue(simRoot, queue);
                                return [`Dismissed ${item.id}`, ...gitRes.notes.map((n) => `  git: ${n}`)];
                            }
                            const ledger = loadLedger(simRoot);
                            const res = logAttempt(ledger, logInput);
                            saveLedger(simRoot, ledger);
                            removeQueueItem(queue, canonicalQid);
                            saveQueue(simRoot, queue);
                            const reopenedNote = res.reopened ? " (reopened)" : "";
                            const revertedNote = res.attempt.reverted ? " (reverted)" : "";
                            const verb = res.created ? "Created" : "Updated";
                            const out = [
                                `Promoted ${item.id} -> ${verb} ${res.problem.id}${reopenedNote}: attempt ${res.attempt.attempt} ${res.attempt.verdict}${revertedNote}`,
                                ...gitRes.notes.map((n) => `  git: ${n}`),
                            ];
                            for (const w of res.warnings) {
                                out.push(`warning: ${w}`);
                            }
                            return out;
                        });
                        return { text: lines.join("\n") };
                    }
                    if (dismiss) {
                        const lines = await withProjectLock(simRoot, () => {
                            const queue = loadQueue(simRoot);
                            const item = getQueueItem(queue, canonicalQid);
                            delete item.pending_git_op;
                            let gitRes;
                            try {
                                gitRes = useGit
                                    ? applyPromoteGitAction({
                                        simRoot,
                                        qid: item.id,
                                        provenance: item,
                                        mode: "drop",
                                        otherPending: queue.items.filter((x) => x.id !== item.id),
                                    })
                                    : { notes: [] };
                            }
                            catch (err) {
                                if (err instanceof PromoteConflictError) {
                                    item.pending_git_op = { ...err.pendingGitOp, dismiss: true };
                                    saveQueue(simRoot, queue);
                                }
                                throw err;
                            }
                            applyQueueRemap(queue, gitRes.remappedCommits);
                            removeQueueItem(queue, canonicalQid);
                            saveQueue(simRoot, queue);
                            return [`Dismissed ${item.id}`, ...gitRes.notes.map((n) => `  git: ${n}`)];
                        });
                        return { text: lines.join("\n") };
                    }
                    const lines = await withProjectLock(simRoot, () => {
                        const queue = loadQueue(simRoot);
                        const item = getQueueItem(queue, canonicalQid);
                        delete item.pending_git_op;
                        const ledger = loadLedger(simRoot);
                        const res = logAttempt(ledger, buildLogInput(item, explicitOverrides));
                        let gitRes;
                        try {
                            gitRes = useGit
                                ? applyPromoteGitAction({
                                    simRoot,
                                    qid: item.id,
                                    provenance: item,
                                    mode: res.attempt.reverted ? "drop" : "land",
                                    otherPending: queue.items.filter((x) => x.id !== item.id),
                                })
                                : { notes: [] };
                        }
                        catch (err) {
                            if (err instanceof PromoteConflictError) {
                                item.pending_git_op = {
                                    ...err.pendingGitOp,
                                    dismiss: false,
                                    ...(Object.keys(explicitOverrides).length > 0 ? { overrides: explicitOverrides } : {}),
                                };
                                saveQueue(simRoot, queue);
                            }
                            throw err;
                        }
                        applyQueueRemap(queue, gitRes.remappedCommits);
                        saveLedger(simRoot, ledger);
                        removeQueueItem(queue, canonicalQid);
                        saveQueue(simRoot, queue);
                        const reopenedNote = res.reopened ? " (reopened)" : "";
                        const revertedNote = res.attempt.reverted ? " (reverted)" : "";
                        const verb = res.created ? "Created" : "Updated";
                        const out = [
                            `Promoted ${item.id} -> ${verb} ${res.problem.id}${reopenedNote}: attempt ${res.attempt.attempt} ${res.attempt.verdict}${revertedNote}`,
                            ...gitRes.notes.map((n) => `  git: ${n}`),
                        ];
                        for (const w of res.warnings) {
                            out.push(`warning: ${w}`);
                        }
                        return out;
                    });
                    return { text: lines.join("\n") };
                }
                // Skill draft promotion or dismissal
                if (dismiss) {
                    if (!skill) {
                        throw new SimError("pass 'skill' (<stem>) with dismiss=true (cannot bulk-dismiss with skills=true)");
                    }
                    const rel = await withProjectLock(simRoot, () => dismissSkillDraft(worktreeRoot, skill));
                    return { text: `Dismissed ${rel}` };
                }
                const strict = asOptionalBoolean(rawArgs, "strict") ?? false;
                const asJson = asOptionalBoolean(rawArgs, "json") ?? false;
                const { cfg, report } = await withProjectLock(simRoot, () => {
                    const loaded = loadConfig(simRoot);
                    return { cfg: loaded, report: checkTools(worktreeRoot, loaded, { promote: true, skill }) };
                });
                const isError = !report.ok && (strict || cfg.tool_gate_mode === "enforce");
                if (asJson) {
                    return { text: JSON.stringify(report.toDict(), null, 2), isError };
                }
                return { text: formatToolReport(report), isError };
            }
            case "find": {
                const root = requireProjectRoot(cwd);
                const rawId = asOptionalString(rawArgs, "id");
                const query = asOptionalString(rawArgs, "query") ?? "";
                const tags = asOptionalStringArray(rawArgs, "tags") ?? [];
                const verdicts = [...(asOptionalStringArray(rawArgs, "verdicts") ?? [])];
                const includeArchived = asOptionalBoolean(rawArgs, "include_archived") ?? false;
                const asJson = asOptionalBoolean(rawArgs, "json") ?? false;
                const ledger = loadLedger(root);
                if (rawId !== undefined) {
                    if (query.trim() || tags.length > 0 || verdicts.length > 0) {
                        throw new SimError("cannot combine 'id' lookup with 'query', 'tags', or 'verdicts'");
                    }
                    const tokens = rawId
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean);
                    if (tokens.length === 0) {
                        throw new SimError("'id' must contain at least one problem or queue ID");
                    }
                    const queue = loadQueue(root);
                    const seen = new Set();
                    const jsonItems = [];
                    const textBlocks = [];
                    for (const tok of tokens) {
                        if (isQueueId(tok)) {
                            const item = getQueueItem(queue, tok);
                            if (seen.has(item.id))
                                continue;
                            seen.add(item.id);
                            jsonItems.push(item);
                            textBlocks.push(renderQueueShow(item));
                        }
                        else {
                            const problem = getProblem(ledger, tok);
                            if (seen.has(problem.id))
                                continue;
                            seen.add(problem.id);
                            jsonItems.push(problem);
                            textBlocks.push(renderShow(ledger, problem));
                        }
                    }
                    if (asJson) {
                        const out = tokens.length === 1 ? jsonItems[0] : jsonItems;
                        return { text: JSON.stringify(out, null, 2) };
                    }
                    return { text: textBlocks.join("\n").trimEnd() };
                }
                const results = find(ledger, query, { tags, verdicts, includeArchived });
                if (asJson) {
                    return {
                        text: JSON.stringify(results.map((r) => ({ problem: r.problem, matched_attempts: r.attempts.map((a) => a.attempt) })), null, 2),
                    };
                }
                return { text: renderFind(results).trimEnd() };
            }
            case "archive": {
                const root = requireProjectRoot(cwd);
                const pid = asRequiredString(rawArgs, "id");
                const archived = asOptionalBoolean(rawArgs, "archived") ?? true;
                const msg = await withProjectLock(root, () => {
                    const ledger = loadLedger(root);
                    const res = setArchived(ledger, pid, archived);
                    if (res.changed) {
                        saveLedger(root, ledger);
                    }
                    const state = archived ? "archived" : "unarchived";
                    return res.changed ? `${res.problem.id}: ${state}` : `${res.problem.id}: already ${state}`;
                });
                return { text: msg };
            }
            case "consolidate": {
                const root = requireProjectRoot(cwd);
                const sources = asOptionalStringArray(rawArgs, "sources");
                if (!sources || sources.length === 0) {
                    throw new SimError("'sources' is required and must contain at least one problem ID");
                }
                const name = asRequiredString(rawArgs, "name");
                const tags = asOptionalStringArray(rawArgs, "tags") ?? [];
                const msg = await withProjectLock(root, () => {
                    const ledger = loadLedger(root);
                    const created = consolidateProblems(ledger, { sources, name, tags });
                    saveLedger(root, ledger);
                    const srcList = (created.supersedes ?? []).join(", ");
                    return `Consolidated ${srcList} -> ${created.id} (${created.attempts.length} attempts); archived ${srcList}`;
                });
                return { text: msg };
            }
            case "check_tools": {
                const { simRoot, worktreeRoot } = requireProjectRoots(cwd);
                const staged = asOptionalBoolean(rawArgs, "staged") ?? false;
                const strict = asOptionalBoolean(rawArgs, "strict") ?? false;
                const asJson = asOptionalBoolean(rawArgs, "json") ?? false;
                const cfg = loadConfig(simRoot);
                const report = checkTools(worktreeRoot, cfg, { staged });
                const isError = !report.ok && (strict || cfg.tool_gate_mode === "enforce");
                if (asJson) {
                    return { text: JSON.stringify(report.toDict(), null, 2), isError };
                }
                return { text: formatToolReport(report), isError };
            }
        }
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { text: `error: ${message}`, isError: true };
    }
}
// --------------------------------------------------------------------------- JSON-RPC 2.0 stdio transport
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
function rpcOk(id, result) {
    return { jsonrpc: "2.0", id, result };
}
function rpcErr(id, code, message) {
    return { jsonrpc: "2.0", id, error: { code, message } };
}
export async function handleJsonRpcMessage(msg) {
    if (!isPlainObject(msg)) {
        return rpcErr(null, -32600, "Invalid Request");
    }
    const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;
    const id = hasId ? msg.id : null;
    const method = msg.method;
    if (typeof method !== "string" || !method) {
        return hasId ? rpcErr(id, -32600, "Invalid Request: missing method") : null;
    }
    // Notifications have no id and MUST NOT receive a JSON-RPC response.
    if (!hasId) {
        return null;
    }
    const params = isPlainObject(msg.params) ? msg.params : {};
    switch (method) {
        case "initialize": {
            const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
            const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
                ? requested
                : SUPPORTED_PROTOCOL_VERSIONS[0];
            return rpcOk(id, {
                protocolVersion,
                capabilities: { tools: {} },
                serverInfo: {
                    name: "sim-harness",
                    version: VERSION,
                },
            });
        }
        case "ping": {
            return rpcOk(id, {});
        }
        case "tools/list": {
            return rpcOk(id, {
                tools: SIM_TOOL_DEFINITIONS,
            });
        }
        case "tools/call": {
            const toolName = params.name;
            if (typeof toolName !== "string" || !TOOL_BY_NAME.has(toolName)) {
                return rpcErr(id, -32602, `Unknown tool: ${String(toolName)}`);
            }
            const result = await executeSimTool(toolName, params.arguments ?? {});
            const payload = {
                content: [{ type: "text", text: result.text }],
            };
            if (result.isError) {
                payload.isError = true;
            }
            return rpcOk(id, payload);
        }
        default: {
            return rpcErr(id, -32601, `Method not found: ${method}`);
        }
    }
}
export function startStdioServer(input = process.stdin, output = process.stdout) {
    let buffer = "";
    let queue = Promise.resolve();
    const processLine = (rawLine) => {
        const line = rawLine.replace(/\r$/, "").trim();
        if (!line)
            return;
        queue = queue.then(async () => {
            let parsed;
            try {
                parsed = JSON.parse(line);
            }
            catch {
                output.write(JSON.stringify(rpcErr(null, -32700, "Parse error")) + "\n");
                return;
            }
            try {
                const res = await handleJsonRpcMessage(parsed);
                if (res !== null) {
                    output.write(JSON.stringify(res) + "\n");
                }
            }
            catch (err) {
                const fallbackId = isPlainObject(parsed) && Object.prototype.hasOwnProperty.call(parsed, "id")
                    ? parsed.id
                    : null;
                output.write(JSON.stringify(rpcErr(fallbackId, -32603, err instanceof Error ? err.message : String(err))) + "\n");
            }
        });
    };
    output.on("error", (err) => {
        if (err.code !== "EPIPE") {
            throw err;
        }
    });
    input.setEncoding("utf8");
    input.on("data", (chunk) => {
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 1);
            processLine(line);
        }
    });
    input.on("end", () => {
        if (buffer.trim()) {
            processLine(buffer);
            buffer = "";
        }
    });
}
function isDirectMain() {
    if (!process.argv[1])
        return false;
    try {
        return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
    }
    catch {
        return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
    }
}
if (isDirectMain()) {
    startStdioServer();
}
