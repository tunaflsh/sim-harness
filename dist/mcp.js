#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_FILE, defaultConfig, detectGitWorktree, isInitialized, LEDGER_FILE, ledgerPath, loadConfig, resolveSimRoots, SIM_DIR, SimError, TOOL_GATE_MODES, validateConfig, VCS_MODES, VERSION, withProjectLock, writeConfig, } from "./config.js";
import { consolidateProblems, find, loadLedger, logAttempt, newLedger, renderFind, renderShowMany, renderSummary, resolveShowIds, saveLedger, setArchived, VERDICTS, } from "./ledger.js";
import { configureVcs, contextWarnings, installGitHook, syncAll, SyncError } from "./sync.js";
import { checkTools, formatToolReport } from "./tool-gate.js";
export const SIM_TOOL_NAMES = [
    "summary",
    "show",
    "find",
    "check_tools",
    "log",
    "archive",
    "consolidate",
    "promote_skills",
    "init",
];
export const READ_ONLY_SIM_TOOLS = new Set([
    "summary",
    "show",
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
        description: "Pull the SIM experiment briefing (full entries within budget, or a 1-line index when over budget). " +
            "Call at task start and after compaction.",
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
            },
            required: ["cwd"],
        },
    },
    {
        name: "show",
        description: "Show full attempt history, files, evidence paths, and provenance for one or more problem IDs.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: {
                    type: "string",
                    description: 'Problem ID (P#), or comma-separated IDs (e.g. "P1,P3").',
                },
                json: { type: "boolean", description: "Return JSON output." },
            },
            required: ["cwd", "id"],
        },
    },
    {
        name: "find",
        description: "Search SIM problems and attempts across active and archived history.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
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
                include_archived: { type: "boolean", description: "Include archived problems." },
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
        name: "log",
        description: "Record one substantive tested attempt and its observed outcome. Pass either id or name (not both); " +
            "name reuses a case/punctuation-normalized match on active problems or creates a new P#. " +
            "falsified defaults reverted=true (other verdicts including regressed default reverted=false); pass reopen=true to log against an archived problem.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: { type: "string", description: "Existing problem ID (P#). Pass either id or name (not both)." },
                name: {
                    type: "string",
                    description: "Problem title (reuses case/punctuation-normalized match or creates P#). Pass either id or name (not both).",
                },
                what: { type: "string", description: "What was tried and why (1-2 sentences)." },
                observed: { type: "string", description: "Actual observed outcome (1-2 sentences)." },
                verdict: { type: "string", enum: [...VERDICTS], description: "Evaluated outcome." },
                predicted: { type: "string", description: "Optional predicted outcome." },
                reverted: {
                    type: "boolean",
                    description: "Whether changes were reverted (default: true for falsified; false for partial, fixed, and regressed).",
                },
                reopen: { type: "boolean", description: "Unarchive an archived problem when logging against it." },
                files: { type: "array", items: { type: "string" }, description: "Repo-relative modified or inspected file paths." },
                evidence: {
                    type: "array",
                    items: { type: "string" },
                    description: "Repo-relative paths to logs, diffs, or captures (or commit refs for historical backfills).",
                },
                tags: { type: "array", items: { type: "string" }, description: "Tags to append to the problem." },
                harness: { type: "string", description: "Optional harness audit tag (falls back to SIM_HARNESS env var)." },
                model: { type: "string", description: "Optional model audit tag (falls back to SIM_MODEL env var)." },
                timestamp: {
                    type: "string",
                    description: "Optional ISO-8601 timestamp (e.g. 2025-05-01T12:00:00Z) for backdating a historical attempt.",
                },
            },
            required: ["cwd", "what", "observed", "verdict"],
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
        name: "promote_skills",
        description: "Coordinator (or solo agent) tool: validate finalized full-file drafts in .sim/skill-drafts/<stem>.md " +
            "(YAML frontmatter name must match the script filename stem or tool dir name, plus non-empty description), " +
            "atomically write each to <skills_dir>/<stem>/SKILL.md, and remove promoted drafts.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                strict: { type: "boolean", description: "Fail if undocumented tools remain even in warn/off mode." },
                json: { type: "boolean", description: "Return JSON output." },
            },
            required: ["cwd"],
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
                const cfg = loadConfig(root);
                const ledger = loadLedger(root);
                return { text: renderSummary(ledger, cfg, { tags, budget }).trimEnd() };
            }
            case "log": {
                const root = requireProjectRoot(cwd);
                const rawPid = asOptionalString(rawArgs, "id");
                const rawName = asOptionalString(rawArgs, "name");
                const pid = rawPid && rawPid.trim() ? rawPid : undefined;
                const name = rawName && rawName.trim() ? rawName : undefined;
                const what = asRequiredString(rawArgs, "what");
                const observed = asRequiredString(rawArgs, "observed");
                const verdict = asRequiredString(rawArgs, "verdict");
                const predicted = asOptionalString(rawArgs, "predicted");
                const reverted = asOptionalBoolean(rawArgs, "reverted");
                const reopen = asOptionalBoolean(rawArgs, "reopen") ?? false;
                const files = asOptionalStringArray(rawArgs, "files") ?? [];
                const evidence = asOptionalStringArray(rawArgs, "evidence") ?? [];
                const tags = asOptionalStringArray(rawArgs, "tags") ?? [];
                const harness = asOptionalString(rawArgs, "harness") ?? env.SIM_HARNESS ?? "";
                const model = asOptionalString(rawArgs, "model") ?? env.SIM_MODEL ?? "";
                const timestamp = asOptionalString(rawArgs, "timestamp");
                const lines = await withProjectLock(root, () => {
                    const ledger = loadLedger(root);
                    const res = logAttempt(ledger, {
                        pid,
                        name,
                        what,
                        predicted,
                        observed,
                        verdict,
                        reopen,
                        reverted,
                        files,
                        evidence,
                        tags,
                        harness,
                        model,
                        timestamp,
                    });
                    saveLedger(root, ledger);
                    const out = [];
                    const reopenedNote = res.reopened ? " (reopened)" : "";
                    const revertedNote = res.attempt.reverted ? " (reverted)" : "";
                    const verb = res.created ? "Created" : "Updated";
                    out.push(`${verb} ${res.problem.id}${reopenedNote}: attempt ${res.attempt.attempt} ${res.attempt.verdict}${revertedNote}`);
                    for (const w of res.warnings) {
                        out.push(`warning: ${w}`);
                    }
                    return out;
                });
                return { text: lines.join("\n") };
            }
            case "show": {
                const root = requireProjectRoot(cwd);
                const rawId = asRequiredString(rawArgs, "id");
                const asJson = asOptionalBoolean(rawArgs, "json") ?? false;
                const ledger = loadLedger(root);
                const { tokens, entries } = resolveShowIds(ledger, [rawId]);
                if (tokens.length === 0) {
                    throw new SimError("'id' must contain at least one problem ID");
                }
                if (asJson) {
                    const out = tokens.length === 1 ? entries[0].problem : entries.map((e) => e.problem);
                    return { text: JSON.stringify(out, null, 2) };
                }
                return { text: renderShowMany(ledger, entries).trimEnd() };
            }
            case "find": {
                const root = requireProjectRoot(cwd);
                const query = asOptionalString(rawArgs, "query") ?? "";
                const tags = asOptionalStringArray(rawArgs, "tags") ?? [];
                const verdicts = [...(asOptionalStringArray(rawArgs, "verdicts") ?? [])];
                const includeArchived = asOptionalBoolean(rawArgs, "include_archived") ?? false;
                const asJson = asOptionalBoolean(rawArgs, "json") ?? false;
                const ledger = loadLedger(root);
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
            case "promote_skills": {
                const { simRoot, worktreeRoot } = requireProjectRoots(cwd);
                const strict = asOptionalBoolean(rawArgs, "strict") ?? false;
                const asJson = asOptionalBoolean(rawArgs, "json") ?? false;
                const { cfg, report } = await withProjectLock(simRoot, () => {
                    const loaded = loadConfig(simRoot);
                    return { cfg: loaded, report: checkTools(worktreeRoot, loaded, { promote: true }) };
                });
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
