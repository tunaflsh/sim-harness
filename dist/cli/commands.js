import * as path from "node:path";
import { executeInit } from "../app/init.js";
import { executeArchive, executeConsolidate } from "../app/ledger-ops.js";
import { executeProposePrepare, executeProposeStatus, executeSelect, } from "../app/propose.js";
import { executeCheckTools, executeFind, executeSummary } from "../app/query.js";
import { executeDismissSkill, executePromoteAccept, executePromoteContinue, executePromoteDismiss, executePromoteSkills, executeQueue, } from "../app/queue-promote.js";
import { CONFIG_FILE, resolveSimRoots, SIM_DIR, TOOL_GATE_MODES, VCS_MODES, VERSION, } from "../config.js";
import { SimError } from "../core/errors.js";
import { ON_PUSHED_MODES } from "../git/types.js";
import { LEDGER_FILE } from "../ledger/store.js";
import { isVerdict, VERDICTS } from "../ledger/types.js";
import { computeUsageStats, renderUsageStats } from "../usage/analytics.js";
import { buildUsageEvent, extractErrorInfo, recordUsageEvent, resetUsageLog } from "../usage/store.js";
import { parseIntStrict, parsePositiveInt, parseSubArgs, splitCsv, UsageError, } from "./argv.js";
import { MAIN_HELP, SUB_HELP } from "./help.js";
import { promptInteractiveInit } from "./interactive.js";
export function defaultIO() {
    return {
        stdout: (text) => process.stdout.write(text),
        stderr: (text) => process.stderr.write(text),
        isTTY: Boolean(process.stdin.isTTY),
        env: process.env,
        cwd: process.cwd(),
    };
}
export function resolveCwd(io, projectArg) {
    return path.resolve(io.cwd, projectArg ?? ".");
}
function printLine(io, line) {
    io.stdout(line + "\n");
}
function printErr(io, msg) {
    io.stderr(`sim: ${msg}\n`);
}
function projectRoots(projectArg, cwd) {
    if (projectArg !== undefined) {
        const target = path.resolve(cwd, projectArg);
        const roots = resolveSimRoots(target);
        if (!roots || (roots.worktreeRoot !== target && roots.simRoot !== target)) {
            throw new SimError(`${target} is not a sim-harness project (run \`sim init\` there first)`);
        }
        return roots;
    }
    const roots = resolveSimRoots(cwd);
    if (roots === null) {
        throw new SimError("no .sim/config.json found in this directory or any parent; run `sim init` first");
    }
    return roots;
}
const CLI_PROMOTE_STYLE = {
    observedLabel: "--observed",
    verdictLabel: "--verdict",
    rerunPromoteHint: (id) => `\`sim promote ${id}\` without --continue`,
};
const CLI_TRACKED_TOOLS = {
    init: "init",
    queue: "queue",
    promote: "promote",
    propose: "propose",
    select: "select",
    archive: "archive",
    consolidate: "consolidate",
    summary: "summary",
    find: "find",
    "check-tools": "check_tools",
};
async function cmdInit(args, globalProject, io, usage) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["interactive", "force", "install-git-hook"]),
        strings: new Set([
            "tools-dir",
            "skills-dir",
            "tool-gate-mode",
            "summary-budget-chars",
            "vcs-mode",
            "queue-rule",
            "tool-rule",
            "propose-dir",
        ]),
        repeatableStrings: new Set(["sync-target", "tools-ignore"]),
        aliases: { "-i": "--interactive" },
    });
    if (parsed.help) {
        usage.skip = true;
        io.stdout(SUB_HELP.init);
        return 0;
    }
    if (parsed.positionals.length > 0) {
        throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
    }
    const root = resolveCwd(io, parsed.flags.project ?? globalProject);
    const patch = {};
    if (parsed.flags["tools-dir"] !== undefined) {
        patch.toolsDir = parsed.flags["tools-dir"];
    }
    if (parsed.flags["skills-dir"] !== undefined) {
        patch.skillsDir = parsed.flags["skills-dir"];
    }
    if (parsed.flags["tool-gate-mode"] !== undefined) {
        const mode = parsed.flags["tool-gate-mode"];
        if (!TOOL_GATE_MODES.includes(mode)) {
            throw new UsageError(`--tool-gate-mode must be one of ${TOOL_GATE_MODES.join(", ")}`);
        }
        patch.toolGateMode = mode;
    }
    if (parsed.flags["summary-budget-chars"] !== undefined) {
        patch.summaryBudgetChars = parseIntStrict(parsed.flags["summary-budget-chars"], "--summary-budget-chars");
    }
    if (parsed.flags["vcs-mode"] !== undefined) {
        const mode = parsed.flags["vcs-mode"];
        if (!VCS_MODES.includes(mode)) {
            throw new UsageError(`--vcs-mode must be one of ${VCS_MODES.join(", ")}`);
        }
        patch.vcsMode = mode;
    }
    if (parsed.flags["sync-target"] !== undefined) {
        patch.syncTargets = [...parsed.flags["sync-target"]];
    }
    if (parsed.flags["tools-ignore"] !== undefined) {
        patch.toolsIgnore = [...parsed.flags["tools-ignore"]];
    }
    if (parsed.flags["queue-rule"] !== undefined) {
        patch.queueRule = parsed.flags["queue-rule"];
    }
    if (parsed.flags["tool-rule"] !== undefined) {
        patch.toolRule = parsed.flags["tool-rule"];
    }
    if (parsed.flags["propose-dir"] !== undefined) {
        patch.proposeDir = parsed.flags["propose-dir"];
    }
    const interactive = Boolean(parsed.flags.interactive);
    const outcome = await executeInit({
        root,
        force: Boolean(parsed.flags.force),
        installGitHook: Boolean(parsed.flags["install-git-hook"]),
        patch,
        createDir: false,
        validateExistingLedger: true,
        worktreeLabel: "`sim init`",
        preValidate: !interactive,
        ...(interactive
            ? {
                beforePrepare: () => {
                    if (!io.isTTY) {
                        throw new SimError("--interactive needs a terminal; pass flags instead (see `sim init -h`)");
                    }
                },
                prepareConfig: (base) => promptInteractiveInit(io, base),
            }
            : {}),
    });
    usage.roots = { simRoot: outcome.root, worktreeRoot: outcome.root };
    usage.meta.outcome = outcome.existing ? "reconfigured" : "initialized";
    if (outcome.syncFailed) {
        usage.ok = false;
        usage.errorCode = "SyncError";
        usage.error = outcome.syncError;
    }
    if (outcome.syncFailed && outcome.syncError) {
        printErr(io, outcome.syncError);
    }
    for (const w of outcome.warnings) {
        printErr(io, `warning: ${w}`);
    }
    printLine(io, `${outcome.existing ? "Reconfigured" : "Initialized"} sim-harness in ${outcome.root}`);
    printLine(io, `  config: ${SIM_DIR}/${CONFIG_FILE}`);
    printLine(io, `  ledger: ${SIM_DIR}/${LEDGER_FILE} (${outcome.ledgerCreated ? "created" : "kept existing"})`);
    for (const msg of outcome.vcsMessages) {
        printLine(io, `  vcs: ${msg}`);
    }
    for (const [p, status] of outcome.syncResults) {
        printLine(io, `  sync: ${p} (${status})`);
    }
    if (outcome.hookNote) {
        printLine(io, `  hook: ${outcome.hookNote}`);
    }
    return outcome.syncFailed ? 2 : 0;
}
async function cmdArchive(args, globalProject, io, usage) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["unarchive"]),
    });
    if (parsed.help) {
        usage.skip = true;
        io.stdout(SUB_HELP.archive);
        return 0;
    }
    if (parsed.positionals.length !== 1) {
        throw new UsageError("usage: sim archive <P#> [--unarchive]");
    }
    const [pid] = parsed.positionals;
    const archived = !parsed.flags.unarchive;
    const roots = projectRoots(parsed.flags.project ?? globalProject, io.cwd);
    usage.roots = roots;
    const res = await executeArchive({ simRoot: roots.simRoot, id: pid, archived });
    usage.meta.problem_ids = [res.problem.id];
    usage.meta.outcome = res.state;
    if (res.changed) {
        printLine(io, `${res.problem.id}: ${res.state}`);
        if (res.gitNote) {
            printLine(io, `  git: ${res.gitNote}`);
        }
    }
    else {
        printLine(io, `${res.problem.id}: already ${res.state} (unchanged)`);
    }
    return 0;
}
async function cmdConsolidate(args, globalProject, io, usage) {
    const parsed = parseSubArgs(args, {
        strings: new Set(["name"]),
        multi: new Set(["tags"]),
    });
    if (parsed.help) {
        usage.skip = true;
        io.stdout(SUB_HELP.consolidate);
        return 0;
    }
    const sources = splitCsv(parsed.positionals);
    if (sources.length === 0) {
        throw new UsageError('usage: sim consolidate <P#> [P# ...] --name "..." [--tags ...]');
    }
    const name = parsed.flags.name;
    if (name === undefined) {
        throw new UsageError("--name is required");
    }
    const tags = splitCsv(parsed.flags.tags ?? []);
    const roots = projectRoots(parsed.flags.project ?? globalProject, io.cwd);
    usage.roots = roots;
    const res = await executeConsolidate({ simRoot: roots.simRoot, sources, name, tags });
    usage.meta.problem_ids = [...res.sources, res.created.id];
    usage.meta.outcome = "consolidated";
    printLine(io, res.summaryLine);
    if (res.gitNote) {
        printLine(io, `  git: ${res.gitNote}`);
    }
    return 0;
}
async function cmdSummary(args, globalProject, io, usage) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["include-queue"]),
        strings: new Set(["budget"]),
        repeatableStrings: new Set(["tag"]),
    });
    if (parsed.help) {
        usage.skip = true;
        io.stdout(SUB_HELP.summary);
        return 0;
    }
    if (parsed.positionals.length > 0) {
        throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
    }
    let budget;
    if (parsed.flags.budget !== undefined) {
        budget = parsePositiveInt(parsed.flags.budget, "--budget");
    }
    const roots = projectRoots(parsed.flags.project ?? globalProject, io.cwd);
    usage.roots = roots;
    const tags = splitCsv(parsed.flags.tag ?? []);
    const includeQueue = Boolean(parsed.flags["include-queue"]);
    usage.meta.include_queue = includeQueue;
    if (tags.length > 0)
        usage.meta.tags = tags;
    const res = executeSummary({
        simRoot: roots.simRoot,
        tags,
        budget,
        includeQueue,
    });
    usage.meta.mode = res.mode;
    usage.meta.chars = res.chars;
    usage.meta.budget = res.budget;
    usage.meta.shown_ids = res.shownIds;
    io.stdout(res.text);
    return 0;
}
async function cmdFind(args, globalProject, io, usage) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["include-archived", "json"]),
        repeatableStrings: new Set(["id", "tag", "verdict"]),
    });
    if (parsed.help) {
        usage.skip = true;
        io.stdout(SUB_HELP.find);
        return 0;
    }
    const roots = projectRoots(parsed.flags.project ?? globalProject, io.cwd);
    usage.roots = roots;
    const rawIdFlags = parsed.flags.id;
    if (rawIdFlags !== undefined) {
        usage.meta.find_mode = "id";
        usage.meta.lookup_ids = splitCsv(rawIdFlags);
        if (parsed.positionals.length > 0 ||
            parsed.flags.tag !== undefined ||
            parsed.flags.verdict !== undefined) {
            throw new UsageError("cannot combine --id lookup with query, --tag, or --verdict");
        }
        if (splitCsv(rawIdFlags).length === 0) {
            throw new UsageError("usage: sim find --id <P#|Q#> [--id ...] [--json]");
        }
        const res = executeFind({ simRoot: roots.simRoot, ids: rawIdFlags });
        if (res.mode === "id") {
            usage.meta.lookup_ids = res.lookupIds;
            usage.meta.match_count = res.matchCount;
        }
        if (parsed.flags.json) {
            printLine(io, JSON.stringify(res.json, null, 2));
            return 0;
        }
        io.stdout(res.text);
        return 0;
    }
    const query = parsed.positionals.join(" ");
    const tags = splitCsv(parsed.flags.tag ?? []);
    usage.meta.find_mode = "search";
    if (query.trim())
        usage.meta.query = query;
    if (tags.length > 0)
        usage.meta.tags = tags;
    const res = executeFind({
        simRoot: roots.simRoot,
        query,
        tags,
        verdicts: splitCsv(parsed.flags.verdict ?? []),
        includeArchived: Boolean(parsed.flags["include-archived"]),
    });
    if (res.mode === "search") {
        usage.meta.matched_ids = res.matchedIds;
        usage.meta.match_count = res.matchCount;
    }
    if (parsed.flags.json) {
        printLine(io, JSON.stringify(res.json, null, 2));
    }
    else {
        io.stdout(res.text);
    }
    return res.matchCount > 0 ? 0 : 1;
}
async function cmdCheckTools(args, globalProject, io, usage) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["json", "strict", "staged"]),
    });
    if (parsed.help) {
        usage.skip = true;
        io.stdout(SUB_HELP["check-tools"]);
        return 0;
    }
    if (parsed.positionals.length > 0) {
        throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
    }
    const staged = Boolean(parsed.flags.staged);
    const strict = Boolean(parsed.flags.strict);
    const asJson = Boolean(parsed.flags.json);
    const roots = projectRoots(parsed.flags.project ?? globalProject, io.cwd);
    usage.roots = roots;
    const res = executeCheckTools({ simRoot: roots.simRoot, worktreeRoot: roots.worktreeRoot, staged, strict });
    usage.meta.outcome = res.failed ? "failed" : "ok";
    if (res.failed) {
        usage.ok = false;
        usage.errorCode = "CheckToolsFailed";
        usage.error = res.text;
    }
    printLine(io, asJson ? JSON.stringify(res.json, null, 2) : res.text);
    return res.failed ? 1 : 0;
}
async function cmdQueue(args, globalProject, io, usage) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["reverted", "no-reverted", "backfill"]),
        strings: new Set([
            "id",
            "name",
            "what",
            "predicted",
            "observed",
            "verdict",
            "base-commit",
            "tip-commit",
            "timestamp",
        ]),
        multi: new Set(["files", "evidence", "commits", "tags"]),
    });
    if (parsed.help) {
        usage.skip = true;
        io.stdout(SUB_HELP.queue);
        return 0;
    }
    if (parsed.positionals.length > 0) {
        throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
    }
    const pid = parsed.flags.id;
    const name = parsed.flags.name;
    if (pid === undefined && name === undefined) {
        throw new UsageError("one of --id or --name is required");
    }
    if (pid !== undefined && name !== undefined) {
        throw new UsageError("pass either --id or --name, not both");
    }
    if (parsed.flags.reverted && parsed.flags["no-reverted"]) {
        throw new UsageError("pass either --reverted or --no-reverted, not both");
    }
    if (parsed.flags.what === undefined) {
        throw new UsageError("--what is required");
    }
    const verdict = parsed.flags.verdict;
    if (verdict !== undefined && !isVerdict(verdict)) {
        throw new UsageError(`--verdict must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(verdict)}`);
    }
    const reverted = parsed.flags.reverted ? true : parsed.flags["no-reverted"] ? false : undefined;
    const roots = projectRoots(parsed.flags.project ?? globalProject, io.cwd);
    usage.roots = roots;
    const backfill = Boolean(parsed.flags.backfill);
    usage.meta.backfill = backfill;
    const res = await executeQueue({
        simRoot: roots.simRoot,
        worktreeRoot: roots.worktreeRoot,
        pid,
        name,
        what: parsed.flags.what,
        predicted: parsed.flags.predicted,
        observed: parsed.flags.observed,
        verdict,
        reverted,
        files: parsed.flags.files ?? [],
        evidence: parsed.flags.evidence ?? [],
        commits: splitCsv(parsed.flags.commits ?? []),
        tags: splitCsv(parsed.flags.tags ?? []),
        timestamp: parsed.flags.timestamp,
        baseCommit: parsed.flags["base-commit"],
        tipCommit: parsed.flags["tip-commit"],
        backfill,
    });
    if (res.item.problem_id) {
        usage.meta.problem_ids = [res.item.problem_id];
    }
    usage.meta.outcome = "queued";
    for (const w of res.warnings) {
        printErr(io, `warning: ${w}`);
    }
    printLine(io, res.summaryLine);
    return 0;
}
async function cmdPromote(args, globalProject, io, usage) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["skills", "dismiss", "continue", "json", "strict", "reverted", "no-reverted"]),
        strings: new Set([
            "skill",
            "on-pushed",
            "problem-id",
            "name",
            "observed",
            "verdict",
        ]),
        multi: new Set(["tags"]),
    });
    if (parsed.help) {
        usage.skip = true;
        io.stdout(SUB_HELP.promote);
        return 0;
    }
    if (parsed.positionals.length > 1) {
        throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.slice(1).join(" ")}`);
    }
    const qid = parsed.positionals[0];
    const skillsAll = Boolean(parsed.flags.skills);
    const skill = parsed.flags.skill;
    const dismiss = Boolean(parsed.flags.dismiss);
    const continueOp = Boolean(parsed.flags.continue);
    const onPushedRaw = parsed.flags["on-pushed"];
    if (onPushedRaw !== undefined && !ON_PUSHED_MODES.includes(onPushedRaw)) {
        throw new UsageError(`--on-pushed must be one of ${ON_PUSHED_MODES.join(", ")}`);
    }
    const onPushed = onPushedRaw;
    const hasQueueTarget = qid !== undefined;
    const hasSkillTarget = skillsAll || skill !== undefined;
    if (!hasQueueTarget && !hasSkillTarget) {
        throw new UsageError("usage: sim promote <Q#> [--dismiss] ... | sim promote --skills | sim promote --skill <name> [--dismiss]");
    }
    if (hasQueueTarget && hasSkillTarget) {
        throw new UsageError("cannot combine <Q#> with --skills/--skill");
    }
    if (skillsAll && skill !== undefined) {
        throw new UsageError("pass either --skills or --skill, not both");
    }
    if (continueOp && hasSkillTarget) {
        throw new UsageError("cannot combine --continue with --skills/--skill");
    }
    if (continueOp && onPushed !== undefined) {
        throw new UsageError("cannot combine --continue with --on-pushed");
    }
    const roots = projectRoots(parsed.flags.project ?? globalProject, io.cwd);
    usage.roots = roots;
    const { simRoot, worktreeRoot } = roots;
    if (hasQueueTarget) {
        if (parsed.flags.reverted && parsed.flags["no-reverted"]) {
            throw new UsageError("pass either --reverted or --no-reverted, not both");
        }
        const overridePid = parsed.flags["problem-id"];
        const overrideName = parsed.flags.name;
        if (overridePid !== undefined && overrideName !== undefined) {
            throw new UsageError("pass either --problem-id or --name, not both");
        }
        const overrideVerdict = parsed.flags.verdict;
        if (overrideVerdict !== undefined && !isVerdict(overrideVerdict)) {
            throw new UsageError(`--verdict must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(overrideVerdict)}`);
        }
        const overrideReverted = parsed.flags.reverted ? true : parsed.flags["no-reverted"] ? false : undefined;
        const explicitOverrides = {
            ...(overridePid !== undefined ? { problem_id: overridePid } : {}),
            ...(overrideName !== undefined ? { name: overrideName } : {}),
            ...(parsed.flags.observed !== undefined ? { observed: parsed.flags.observed } : {}),
            ...(overrideVerdict !== undefined ? { verdict: overrideVerdict } : {}),
            ...(overrideReverted !== undefined ? { reverted: overrideReverted } : {}),
            ...(parsed.flags.tags !== undefined ? { tags: splitCsv(parsed.flags.tags) } : {}),
        };
        const res = continueOp
            ? await executePromoteContinue({
                simRoot,
                qid,
                dismiss,
                overrides: explicitOverrides,
                style: CLI_PROMOTE_STYLE,
            })
            : dismiss
                ? await executePromoteDismiss({ simRoot, qid, onPushed })
                : await executePromoteAccept({
                    simRoot,
                    qid,
                    onPushed,
                    overrides: explicitOverrides,
                    style: CLI_PROMOTE_STYLE,
                });
        usage.meta.outcome = res.dismissed ? "dismissed" : "accepted";
        if (res.logResult) {
            usage.meta.problem_ids = [res.logResult.problem.id];
        }
        for (const w of res.warnings) {
            printErr(io, `warning: ${w}`);
        }
        printLine(io, res.summaryLine);
        for (const n of res.gitNotes) {
            printLine(io, `  git: ${n}`);
        }
        return 0;
    }
    // Skill draft promotion or dismissal
    if (dismiss) {
        if (!skill) {
            throw new UsageError("pass --skill <name> with --dismiss (cannot bulk-dismiss with --skills)");
        }
        const res = await executeDismissSkill({ simRoot, worktreeRoot, skill });
        usage.meta.outcome = "skill_dismissed";
        printLine(io, res.summaryLine);
        return 0;
    }
    const strict = Boolean(parsed.flags.strict);
    const asJson = Boolean(parsed.flags.json);
    const res = await executePromoteSkills({ simRoot, worktreeRoot, skill, strict });
    usage.meta.outcome = res.failed ? "skills_failed" : "skills_promoted";
    if (res.failed) {
        usage.ok = false;
        usage.errorCode = "CheckToolsFailed";
        usage.error = res.text;
    }
    printLine(io, asJson ? JSON.stringify(res.json, null, 2) : res.text);
    return res.failed ? 1 : 0;
}
async function cmdPropose(args, globalProject, io, usage) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["status", "json"]),
        strings: new Set(["goal", "count", "baseline", "eval-cmd", "setup-cmd", "batch"]),
        aliases: { "--batch-id": "--batch" },
    });
    if (parsed.help) {
        usage.skip = true;
        io.stdout(SUB_HELP.propose);
        return 0;
    }
    if (parsed.positionals.length > 1) {
        throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.slice(1).join(" ")}`);
    }
    const pos = parsed.positionals[0];
    if (pos !== undefined && pos !== "prepare" && pos !== "status") {
        throw new UsageError(`unknown propose subcommand ${JSON.stringify(pos)} (expected prepare | status)`);
    }
    const statusOnly = Boolean(parsed.flags.status) || pos === "status";
    if (pos === "prepare" && Boolean(parsed.flags.status)) {
        throw new UsageError("cannot combine `prepare` with --status");
    }
    const asJson = Boolean(parsed.flags.json);
    const batchId = parsed.flags.batch;
    const roots = projectRoots(parsed.flags.project ?? globalProject, io.cwd);
    usage.roots = roots;
    const { simRoot, worktreeRoot } = roots;
    if (statusOnly) {
        usage.meta.outcome = "status";
        const res = executeProposeStatus({ simRoot, batchId });
        if (asJson) {
            printLine(io, JSON.stringify(res.json, null, 2));
        }
        else {
            io.stdout(res.text);
        }
        return 0;
    }
    if (batchId !== undefined) {
        throw new UsageError("--batch is status-only; pass --status or `sim propose status`");
    }
    const goal = parsed.flags.goal;
    if (!goal || !goal.trim()) {
        throw new UsageError("--goal is required unless --status is passed");
    }
    const countRaw = parsed.flags.count;
    const count = countRaw !== undefined ? parseIntStrict(countRaw, "--count") : undefined;
    usage.meta.outcome = "prepare";
    const res = await executeProposePrepare({
        simRoot,
        callingDir: worktreeRoot,
        goal,
        count,
        baseline: parsed.flags.baseline,
        evalCmd: parsed.flags["eval-cmd"],
        setupCmd: parsed.flags["setup-cmd"],
    });
    if (asJson) {
        printLine(io, JSON.stringify(res.json, null, 2));
    }
    else {
        io.stdout(res.text);
    }
    return 0;
}
function parseCliFalsifiedEntries(rawList) {
    if (!rawList || rawList.length === 0)
        return undefined;
    return rawList.map((raw) => {
        const colon = raw.indexOf(":");
        if (colon <= 0 || colon === raw.length - 1) {
            throw new UsageError(`--falsified expects "<Q#>:<observed>", got ${JSON.stringify(raw)}`);
        }
        return {
            id: raw.slice(0, colon).trim(),
            observed: raw.slice(colon + 1).trim(),
        };
    });
}
async function cmdSelect(args, globalProject, io, usage) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["dismiss-all", "json"]),
        strings: new Set(["batch", "winner", "verdict", "observed"]),
        repeatableStrings: new Set(["falsified"]),
        aliases: { "--batch-id": "--batch" },
    });
    if (parsed.help) {
        usage.skip = true;
        io.stdout(SUB_HELP.select);
        return 0;
    }
    if (parsed.positionals.length > 0) {
        throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
    }
    const roots = projectRoots(parsed.flags.project ?? globalProject, io.cwd);
    usage.roots = roots;
    const { simRoot, worktreeRoot } = roots;
    const res = await executeSelect({
        simRoot,
        callingDir: worktreeRoot,
        batchId: parsed.flags.batch,
        winner: parsed.flags.winner,
        verdict: parsed.flags.verdict,
        observed: parsed.flags.observed,
        dismissAll: Boolean(parsed.flags["dismiss-all"]),
        falsified: parseCliFalsifiedEntries(parsed.flags.falsified),
        style: CLI_PROMOTE_STYLE,
    });
    const problemIds = [];
    if (res.promoted?.logResult)
        problemIds.push(res.promoted.logResult.problem.id);
    for (const f of res.falsified) {
        if (f.logResult)
            problemIds.push(f.logResult.problem.id);
    }
    if (problemIds.length > 0)
        usage.meta.problem_ids = problemIds;
    usage.meta.outcome = res.promoted ? "selected" : "dismissed_all";
    if (parsed.flags.json) {
        printLine(io, JSON.stringify(res.json, null, 2));
    }
    else {
        io.stdout(res.text);
    }
    return 0;
}
async function cmdStats(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["json", "reset", "include-archived"]),
        strings: new Set(["days"]),
    });
    if (parsed.help) {
        io.stdout(SUB_HELP.stats);
        return 0;
    }
    if (parsed.positionals.length > 0) {
        throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
    }
    const reset = Boolean(parsed.flags.reset);
    const asJson = Boolean(parsed.flags.json);
    const includeArchived = Boolean(parsed.flags["include-archived"]);
    const rawDays = parsed.flags.days;
    if (reset && (rawDays !== undefined || includeArchived)) {
        throw new UsageError("cannot combine --reset with --days or --include-archived");
    }
    const days = rawDays !== undefined ? parsePositiveInt(rawDays, "--days") : undefined;
    const { simRoot } = projectRoots(parsed.flags.project ?? globalProject, io.cwd);
    if (reset) {
        const res = resetUsageLog(simRoot);
        if (asJson) {
            printLine(io, JSON.stringify({ reset: true, removed: res.removed }, null, 2));
        }
        else {
            printLine(io, res.removed ? "Reset usage log (.sim/usage.jsonl removed)." : "Usage log already empty.");
        }
        return 0;
    }
    const report = computeUsageStats(simRoot, { days, includeArchived });
    if (asJson) {
        printLine(io, JSON.stringify(report, null, 2));
    }
    else {
        io.stdout(renderUsageStats(report));
    }
    return 0;
}
export async function runCli(argv, ioOverride) {
    const io = { ...defaultIO(), ...ioOverride };
    // Parse leading global options before the subcommand.
    let globalProject;
    let i = 0;
    while (i < argv.length) {
        const tok = argv[i];
        if (tok === "--version") {
            printLine(io, `sim-harness ${VERSION}`);
            return 0;
        }
        if (tok === "-h" || tok === "--help") {
            io.stdout(MAIN_HELP);
            return 0;
        }
        if (tok === "-C" || tok === "--project") {
            if (i + 1 >= argv.length) {
                printErr(io, `${tok} requires a directory`);
                return 2;
            }
            globalProject = argv[i + 1];
            i += 2;
            continue;
        }
        if (tok.startsWith("-C=") || tok.startsWith("--project=")) {
            globalProject = tok.slice(tok.indexOf("=") + 1);
            i += 1;
            continue;
        }
        break;
    }
    if (i >= argv.length) {
        io.stderr(MAIN_HELP);
        return 2;
    }
    const command = argv[i];
    const rest = argv.slice(i + 1);
    const trackedTool = CLI_TRACKED_TOOLS[command];
    const startMs = Date.now();
    const usage = { meta: {}, ok: true };
    try {
        let code;
        switch (command) {
            case "init":
                code = await cmdInit(rest, globalProject, io, usage);
                break;
            case "queue":
                code = await cmdQueue(rest, globalProject, io, usage);
                break;
            case "promote":
                code = await cmdPromote(rest, globalProject, io, usage);
                break;
            case "propose":
                code = await cmdPropose(rest, globalProject, io, usage);
                break;
            case "select":
                code = await cmdSelect(rest, globalProject, io, usage);
                break;
            case "archive":
                code = await cmdArchive(rest, globalProject, io, usage);
                break;
            case "consolidate":
                code = await cmdConsolidate(rest, globalProject, io, usage);
                break;
            case "summary":
                code = await cmdSummary(rest, globalProject, io, usage);
                break;
            case "find":
                code = await cmdFind(rest, globalProject, io, usage);
                break;
            case "check-tools":
                code = await cmdCheckTools(rest, globalProject, io, usage);
                break;
            case "stats":
                return await cmdStats(rest, globalProject, io);
            default:
                throw new UsageError(`unknown command ${JSON.stringify(command)}; run \`sim --help\``);
        }
        if (trackedTool && !usage.skip && usage.roots) {
            recordUsageEvent(usage.roots.simRoot, buildUsageEvent({
                tool: trackedTool,
                channel: "cli",
                ok: usage.ok,
                durationMs: Date.now() - startMs,
                linkedWorktree: usage.roots.worktreeRoot !== usage.roots.simRoot,
                errorCode: usage.ok ? undefined : usage.errorCode,
                error: usage.ok ? undefined : usage.error,
                meta: usage.meta,
            }));
        }
        return code;
    }
    catch (err) {
        if (trackedTool && !usage.skip) {
            let roots = usage.roots;
            if (!roots) {
                try {
                    roots = resolveSimRoots(resolveCwd(io, globalProject)) ?? undefined;
                }
                catch {
                    roots = undefined;
                }
            }
            if (roots) {
                const info = extractErrorInfo(err);
                recordUsageEvent(roots.simRoot, buildUsageEvent({
                    tool: trackedTool,
                    channel: "cli",
                    ok: false,
                    durationMs: Date.now() - startMs,
                    linkedWorktree: roots.worktreeRoot !== roots.simRoot,
                    errorCode: info.error_code,
                    error: info.error,
                    meta: usage.meta,
                }));
            }
        }
        if (err instanceof SimError) {
            printErr(io, err.message);
            return 2;
        }
        throw err;
    }
}
