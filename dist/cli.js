#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { applyPromoteGitAction, CONFIG_FILE, continuePromoteGitAction, defaultConfig, detectGitWorktree, isInitialized, LEDGER_FILE, ledgerPath, loadConfig, PromoteConflictError, resolveQueueGitProvenance, resolveSimRoots, SIM_DIR, SimError, TOOL_GATE_MODES, validateConfig, VCS_MODES, VERSION, withProjectLock, writeConfig, } from "./config.js";
import { archiveProblem, consolidateProblems, find, getProblem, loadLedger, logAttempt, newLedger, renderFind, renderShow, renderSummary, resolveId, saveLedger, unarchiveProblem, VERDICTS, } from "./ledger.js";
import { applyQueueRemap, canonicalQueueId, enqueueAttempt, getQueueItem, isQueueId, loadQueue, removeQueueItem, renderQueueShow, renderQueueSummary, saveQueue, } from "./queue.js";
import { configureVcs, contextWarnings, installGitHook, syncAll, SyncError } from "./sync.js";
import { checkTools, dismissSkillDraft, formatToolReport } from "./tool-gate.js";
function defaultIO() {
    return {
        stdout: (text) => process.stdout.write(text),
        stderr: (text) => process.stderr.write(text),
        isTTY: Boolean(process.stdin.isTTY),
        readStdin: () => fs.readFileSync(0, "utf8"),
        env: process.env,
        cwd: process.cwd(),
    };
}
class UsageError extends SimError {
    constructor(message) {
        super(message);
        this.name = "UsageError";
    }
}
const HELP_MAIN = `sim — sim-harness: evaluated SIM ledger + tool-skill gate (v${VERSION})

Usage: sim [-C DIR] <command> [options]

Commands:
  init         Create or reconfigure .sim/, sync instruction files, optionally install hook
  queue        Queue a candidate attempt (Q#) for coordinator review or delayed feedback
  promote      Accept or dismiss queued Q# entries and finalized .sim/skill-drafts/*.md
  archive      Archive an obsolete problem out of default briefings (--unarchive to restore)
  consolidate  Non-destructively generalize or re-scope problem(s) into a new entry
  summary      Print the SIM briefing of accepted problems (--include-queue for coordinator)
  find         Search accepted problems, or pass --id P#|Q# for full details
  check-tools  Read-only check verifying tools_dir scripts have SKILL.md docs

Global options:
  -C, --project DIR  Project root (default: nearest parent with .sim/config.json)
  --version          Print version
  -h, --help         Show help (or \`sim <command> -h\`)
`;
const COMMAND_HELP = {
    init: `Usage: sim init [options]
  --project-name NAME
  --tools-dir DIR             Tools directory ('' disables the tool gate)
  --skills-dir DIR            Skills directory (default: .agents/skills)
  --tool-gate-mode MODE       enforce | warn | off
  --summary-budget-chars N    Char budget before switching to 1-line index (default: 16000)
  --vcs-mode MODE             tracked (default) | local (.git/info/exclude)
  --sync-target PATH          Repeatable; relative instruction file path (default: AGENTS.md)
  --install-git-hook          Idempotently insert staged pre-commit hook (chains POSIX shell hooks)
  -i, --interactive           Interactive setup prompts (requires a TTY)
  --force                     Reset config to defaults (+flags); ledger is kept
`,
    queue: `Usage: sim queue (--id P# | --name "...") --what "..." [--predicted "..."]
                 [--observed "..."] [--verdict falsified|partial|fixed|regressed]
                 [--reopen] [--reverted | --no-reverted] [--files ...] [--evidence ...]
                 [--tags ...] [--base-commit REV] [--tip-commit REV]
                 [--harness NAME] [--model NAME] [--timestamp ISO]
`,
    promote: `Usage: sim promote <Q#> [--dismiss] [--continue] [--no-git] [--observed "..."] [--verdict V]
                   [--problem-id P# | --name "..."] [--what "..."] [--predicted "..."]
                   [--reopen] [--reverted | --no-reverted] [--files ...] [--evidence ...]
                   [--tags ...] [--harness NAME] [--model NAME] [--timestamp ISO]
       sim promote --skills [--strict] [--json]
       sim promote --skill <stem> [--dismiss] [--strict] [--json]
`,
    archive: `Usage: sim archive <P#> [--unarchive]
`,
    consolidate: `Usage: sim consolidate <P#> [P# ...] --name "..." [--tags ...]
`,
    summary: `Usage: sim summary [--tag TAG]... [--budget N] [--include-queue]
  --tag TAG                   Repeatable; require all specified tags (case-insensitive)
  --include-queue             Coordinator option: include pending Q# queue entries
`,
    find: `Usage: sim find [query...] [--tag TAG]... [--verdict V]... [--include-archived] [--json]
       sim find --id <P#|Q#> [--id ...] [--json]
`,
    "check-tools": `Usage: sim check-tools [--staged] [--strict] [--json]
`,
};
function printLine(io, line) {
    io.stdout(line + "\n");
}
function printErr(io, msg) {
    io.stderr(`sim: ${msg}\n`);
}
function splitCsv(values) {
    const out = [];
    for (const v of values) {
        for (const part of v.split(",")) {
            const t = part.trim();
            if (t)
                out.push(t);
        }
    }
    return out;
}
function parseIntStrict(raw, flag) {
    if (!/^-?\d+$/.test(raw.trim())) {
        throw new UsageError(`${flag} must be an integer, got ${JSON.stringify(raw)}`);
    }
    return Number.parseInt(raw.trim(), 10);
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
function projectRoot(projectArg, cwd) {
    return projectRoots(projectArg, cwd).simRoot;
}
function syncReporting(io, root, cfg) {
    let results;
    let failed = false;
    try {
        results = syncAll(root, cfg);
    }
    catch (err) {
        if (err instanceof SyncError && err.results) {
            printErr(io, err.message);
            results = err.results;
            failed = true;
        }
        else {
            throw err;
        }
    }
    for (const msg of contextWarnings(root, cfg)) {
        printErr(io, `warning: ${msg}`);
    }
    return { results, failed };
}
function parseSubArgs(args, spec) {
    const booleans = new Set([...(spec.booleans ?? []), "help"]);
    const strings = new Set([...(spec.strings ?? []), "project"]);
    const repeatableStrings = spec.repeatableStrings ?? new Set();
    const multi = spec.multi ?? new Set();
    const allowEmptyMulti = spec.allowEmptyMulti ?? new Set();
    const aliases = { "-h": "--help", "-C": "--project", ...(spec.aliases ?? {}) };
    const flags = {};
    const positionals = [];
    let i = 0;
    let endOfOpts = false;
    while (i < args.length) {
        const tok = args[i];
        if (endOfOpts) {
            positionals.push(tok);
            i += 1;
            continue;
        }
        if (tok === "--") {
            endOfOpts = true;
            i += 1;
            continue;
        }
        if (!tok.startsWith("-") || tok === "-") {
            positionals.push(tok);
            i += 1;
            continue;
        }
        let flagToken = tok;
        let eqValue;
        const eqIdx = tok.indexOf("=");
        if (eqIdx !== -1) {
            flagToken = tok.slice(0, eqIdx);
            eqValue = tok.slice(eqIdx + 1);
        }
        if (flagToken in aliases) {
            flagToken = aliases[flagToken];
        }
        if (!flagToken.startsWith("--")) {
            throw new UsageError(`unknown option ${JSON.stringify(tok)}`);
        }
        const name = flagToken.slice(2);
        if (booleans.has(name)) {
            if (eqValue !== undefined) {
                throw new UsageError(`option --${name} does not take a value`);
            }
            flags[name] = true;
            i += 1;
            continue;
        }
        if (strings.has(name) || repeatableStrings.has(name)) {
            let val;
            if (eqValue !== undefined) {
                val = eqValue;
                i += 1;
            }
            else {
                if (i + 1 >= args.length) {
                    throw new UsageError(`option --${name} requires a value`);
                }
                val = args[i + 1];
                i += 2;
            }
            if (repeatableStrings.has(name)) {
                const arr = flags[name] ?? [];
                arr.push(val);
                flags[name] = arr;
            }
            else {
                flags[name] = val;
            }
            continue;
        }
        if (multi.has(name)) {
            const arr = flags[name] ?? [];
            if (eqValue !== undefined) {
                arr.push(eqValue);
                flags[name] = arr;
                i += 1;
                continue;
            }
            i += 1;
            let count = 0;
            while (i < args.length && !args[i].startsWith("-")) {
                arr.push(args[i]);
                i += 1;
                count += 1;
            }
            if (count === 0 && !allowEmptyMulti.has(name)) {
                throw new UsageError(`option --${name} requires at least one value`);
            }
            flags[name] = arr;
            continue;
        }
        throw new UsageError(`unknown option ${JSON.stringify(flagToken)}`);
    }
    return { flags, positionals, help: Boolean(flags.help) };
}
// --------------------------------------------------------------------------- interactive init
async function interactiveInit(io, cfg) {
    let rl = null;
    const askRaw = async (prompt) => {
        if (io.ask) {
            return io.ask(prompt);
        }
        if (!rl) {
            rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        }
        try {
            return await rl.question(prompt);
        }
        catch {
            throw new SimError("interactive init aborted (end of input)");
        }
    };
    const ask = async (prompt, def) => {
        let ans;
        try {
            ans = (await askRaw(`${prompt} [${def}]: `)).trim();
        }
        catch (err) {
            if (err instanceof SimError)
                throw err;
            throw new SimError("interactive init aborted (end of input)");
        }
        return ans || def;
    };
    try {
        printLine(io, "sim-harness init — 3 quick setup prompts (Enter keeps the [default]).\n");
        const toolsDir = await ask("1a. Tools directory ('none' disables the tool gate)", cfg.tools_dir || "none");
        cfg.tools_dir = toolsDir.toLowerCase() === "none" ? "" : toolsDir;
        cfg.skills_dir = await ask("1b. Skills directory", cfg.skills_dir);
        cfg.tool_gate_mode = (await ask("1c. Tool gate mode (enforce/warn/off)", cfg.tool_gate_mode));
        const budgetStr = await ask("2. Summary budget (chars)", String(cfg.summary_budget_chars));
        if (!/^-?\d+$/.test(budgetStr)) {
            throw new SimError(`summary budget must be an integer, got ${JSON.stringify(budgetStr)}`);
        }
        cfg.summary_budget_chars = Number.parseInt(budgetStr, 10);
        cfg.vcs_mode = (await ask("3a. VCS mode (tracked = commit .sim/, local = .git/info/exclude)", cfg.vcs_mode));
        const defaultTargets = cfg.sync_targets.join(",") || "none";
        const targetsStr = await ask("3b. Sync targets (comma-separated relative file paths, or 'none')", defaultTargets);
        cfg.sync_targets = targetsStr.toLowerCase() === "none" ? [] : splitCsv([targetsStr]);
        return cfg;
    }
    finally {
        rl?.close();
    }
}
// --------------------------------------------------------------------------- command handlers
async function cmdInit(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["interactive", "force", "install-git-hook"]),
        strings: new Set([
            "project-name",
            "tools-dir",
            "skills-dir",
            "tool-gate-mode",
            "summary-budget-chars",
            "vcs-mode",
        ]),
        repeatableStrings: new Set(["sync-target"]),
        aliases: { "-i": "--interactive" },
    });
    if (parsed.help) {
        io.stdout(COMMAND_HELP.init);
        return 0;
    }
    if (parsed.positionals.length > 0) {
        throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
    }
    const projectArg = parsed.flags.project ?? globalProject;
    const root = path.resolve(io.cwd, projectArg ?? ".");
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
        throw new SimError(`${root} is not a directory`);
    }
    const wt = detectGitWorktree(root);
    if (wt?.isLinked) {
        throw new SimError(`cannot run \`sim init\` inside a linked git worktree (${wt.worktreeTop}); run \`sim init\` in the primary worktree (${wt.primaryTop})`);
    }
    const force = Boolean(parsed.flags.force);
    const applyInitFlags = (base) => {
        const cfg = {
            ...base,
            tools_ignore: [...base.tools_ignore],
            sync_targets: [...base.sync_targets],
        };
        if (parsed.flags["project-name"] !== undefined) {
            cfg.project = parsed.flags["project-name"];
        }
        if (parsed.flags["tools-dir"] !== undefined) {
            cfg.tools_dir = parsed.flags["tools-dir"];
        }
        if (parsed.flags["skills-dir"] !== undefined) {
            cfg.skills_dir = parsed.flags["skills-dir"];
        }
        if (parsed.flags["tool-gate-mode"] !== undefined) {
            const mode = parsed.flags["tool-gate-mode"];
            if (!TOOL_GATE_MODES.includes(mode)) {
                throw new UsageError(`--tool-gate-mode must be one of ${TOOL_GATE_MODES.join(", ")}`);
            }
            cfg.tool_gate_mode = mode;
        }
        if (parsed.flags["summary-budget-chars"] !== undefined) {
            cfg.summary_budget_chars = parseIntStrict(parsed.flags["summary-budget-chars"], "--summary-budget-chars");
        }
        if (parsed.flags["vcs-mode"] !== undefined) {
            const mode = parsed.flags["vcs-mode"];
            if (!VCS_MODES.includes(mode)) {
                throw new UsageError(`--vcs-mode must be one of ${VCS_MODES.join(", ")}`);
            }
            cfg.vcs_mode = mode;
        }
        if (parsed.flags["sync-target"] !== undefined) {
            cfg.sync_targets = [...parsed.flags["sync-target"]];
        }
        return cfg;
    };
    let interactiveCfg = null;
    let interactiveExisting = false;
    if (parsed.flags.interactive) {
        if (!io.isTTY) {
            throw new SimError("--interactive needs a terminal; pass flags instead (see `sim init -h`)");
        }
        interactiveExisting = isInitialized(root) && !force;
        const base = interactiveExisting ? loadConfig(root) : defaultConfig(path.basename(root));
        interactiveCfg = validateConfig(await interactiveInit(io, applyInitFlags(base)));
    }
    else {
        // Validate flag syntax/values before creating `.sim/` for the lockfile.
        const previewExisting = isInitialized(root) && !force;
        const previewBase = previewExisting ? loadConfig(root) : defaultConfig(path.basename(root));
        validateConfig(applyInitFlags(previewBase));
    }
    const outcome = await withProjectLock(root, () => {
        const existing = interactiveCfg !== null ? interactiveExisting : isInitialized(root) && !force;
        const cfg = interactiveCfg !== null
            ? interactiveCfg
            : validateConfig(applyInitFlags(existing ? loadConfig(root) : defaultConfig(path.basename(root))));
        const lpath = ledgerPath(root);
        const created = !fs.existsSync(lpath);
        if (!created) {
            loadLedger(root); // validate before writing config; never clobber
        }
        const savedCfg = writeConfig(root, cfg);
        if (created) {
            saveLedger(root, newLedger(savedCfg.project));
        }
        const vcsMsgs = configureVcs(root, savedCfg.vcs_mode);
        const { results, failed } = syncReporting(io, root, savedCfg);
        let hookNote = null;
        if (parsed.flags["install-git-hook"]) {
            const hookRes = installGitHook(root);
            hookNote = `pre-commit hook: ${path.relative(root, hookRes.path) || hookRes.path} (${hookRes.status})`;
        }
        const toolReport = checkTools(root, savedCfg);
        if (!toolReport.ok) {
            printErr(io, `warning: ${toolReport.failureMessage()}`);
        }
        return { existing, created, vcsMsgs, results, failed, hookNote };
    });
    printLine(io, `${outcome.existing ? "Reconfigured" : "Initialized"} sim-harness in ${root}`);
    printLine(io, `  config: ${SIM_DIR}/${CONFIG_FILE}`);
    printLine(io, `  ledger: ${SIM_DIR}/${LEDGER_FILE} (${outcome.created ? "created" : "kept existing"})`);
    for (const msg of outcome.vcsMsgs) {
        printLine(io, `  vcs: ${msg}`);
    }
    for (const [p, status] of outcome.results) {
        printLine(io, `  sync: ${p} (${status})`);
    }
    if (outcome.hookNote) {
        printLine(io, `  hook: ${outcome.hookNote}`);
    }
    return outcome.failed ? 2 : 0;
}
async function cmdArchive(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["unarchive"]),
    });
    if (parsed.help) {
        io.stdout(COMMAND_HELP.archive);
        return 0;
    }
    if (parsed.positionals.length !== 1) {
        throw new UsageError("usage: sim archive <P#> [--unarchive]");
    }
    const [pid] = parsed.positionals;
    const archived = !parsed.flags.unarchive;
    const root = projectRoot(parsed.flags.project ?? globalProject, io.cwd);
    await withProjectLock(root, () => {
        const ledger = loadLedger(root);
        const { problem, changed } = archived ? archiveProblem(ledger, pid) : unarchiveProblem(ledger, pid);
        if (changed) {
            saveLedger(root, ledger);
            printLine(io, `${problem.id}: ${archived ? "archived" : "unarchived"}`);
        }
        else {
            printLine(io, `${problem.id}: already ${archived ? "archived" : "unarchived"} (unchanged)`);
        }
    });
    return 0;
}
async function cmdConsolidate(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        strings: new Set(["name"]),
        multi: new Set(["tags"]),
    });
    if (parsed.help) {
        io.stdout(COMMAND_HELP.consolidate);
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
    const root = projectRoot(parsed.flags.project ?? globalProject, io.cwd);
    await withProjectLock(root, () => {
        const ledger = loadLedger(root);
        const created = consolidateProblems(ledger, { sources, name, tags });
        saveLedger(root, ledger);
        const srcList = (created.supersedes ?? []).join(", ");
        printLine(io, `Consolidated ${srcList} -> ${created.id} (${created.attempts.length} attempts); archived ${srcList}`);
    });
    return 0;
}
async function cmdSummary(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["include-queue"]),
        strings: new Set(["budget"]),
        repeatableStrings: new Set(["tag"]),
    });
    if (parsed.help) {
        io.stdout(COMMAND_HELP.summary);
        return 0;
    }
    if (parsed.positionals.length > 0) {
        throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
    }
    let budget;
    if (parsed.flags.budget !== undefined) {
        budget = parseIntStrict(parsed.flags.budget, "--budget");
        if (budget <= 0) {
            throw new SimError("--budget must be a positive integer");
        }
    }
    const root = projectRoot(parsed.flags.project ?? globalProject, io.cwd);
    const cfg = loadConfig(root);
    const ledger = loadLedger(root);
    const pendingLines = parsed.flags["include-queue"] ? renderQueueSummary(loadQueue(root)) : [];
    io.stdout(renderSummary(ledger, cfg, {
        tags: splitCsv(parsed.flags.tag ?? []),
        budget,
        pendingLines,
    }));
    return 0;
}
async function cmdFind(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["include-archived", "json"]),
        repeatableStrings: new Set(["id", "tag", "verdict"]),
    });
    if (parsed.help) {
        io.stdout(COMMAND_HELP.find);
        return 0;
    }
    const root = projectRoot(parsed.flags.project ?? globalProject, io.cwd);
    const ledger = loadLedger(root);
    const rawIdFlags = parsed.flags.id;
    if (rawIdFlags !== undefined) {
        if (parsed.positionals.length > 0 ||
            parsed.flags.tag !== undefined ||
            parsed.flags.verdict !== undefined) {
            throw new UsageError("cannot combine --id lookup with query, --tag, or --verdict");
        }
        const rawTokens = splitCsv(rawIdFlags);
        if (rawTokens.length === 0) {
            throw new UsageError("usage: sim find --id <P#|Q#> [--id ...] [--json]");
        }
        const queue = loadQueue(root);
        const seen = new Set();
        const jsonItems = [];
        const textBlocks = [];
        for (const tok of rawTokens) {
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
        if (parsed.flags.json) {
            const out = rawTokens.length === 1 ? jsonItems[0] : jsonItems;
            printLine(io, JSON.stringify(out, null, 2));
            return 0;
        }
        io.stdout(textBlocks.join("\n"));
        return 0;
    }
    const results = find(ledger, parsed.positionals.join(" "), {
        tags: splitCsv(parsed.flags.tag ?? []),
        verdicts: splitCsv(parsed.flags.verdict ?? []),
        includeArchived: Boolean(parsed.flags["include-archived"]),
    });
    if (parsed.flags.json) {
        printLine(io, JSON.stringify(results.map((r) => ({ problem: r.problem, matched_attempts: r.attempts.map((a) => a.attempt) })), null, 2));
    }
    else {
        io.stdout(renderFind(results));
    }
    return results.length > 0 ? 0 : 1;
}
async function cmdCheckTools(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["json", "strict", "staged"]),
    });
    if (parsed.help) {
        io.stdout(COMMAND_HELP["check-tools"]);
        return 0;
    }
    if (parsed.positionals.length > 0) {
        throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
    }
    const staged = Boolean(parsed.flags.staged);
    const strict = Boolean(parsed.flags.strict);
    const asJson = Boolean(parsed.flags.json);
    const { simRoot, worktreeRoot } = projectRoots(parsed.flags.project ?? globalProject, io.cwd);
    const cfg = loadConfig(simRoot);
    const report = checkTools(worktreeRoot, cfg, { staged });
    if (asJson) {
        printLine(io, JSON.stringify(report.toDict(), null, 2));
    }
    else {
        printLine(io, formatToolReport(report));
    }
    if (report.ok)
        return 0;
    if ((cfg.tool_gate_mode === "warn" || cfg.tool_gate_mode === "off") && !strict) {
        return 0;
    }
    return 1;
}
async function cmdQueue(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["reverted", "no-reverted", "reopen"]),
        strings: new Set([
            "id",
            "name",
            "what",
            "predicted",
            "observed",
            "verdict",
            "base-commit",
            "tip-commit",
            "harness",
            "model",
            "timestamp",
        ]),
        multi: new Set(["files", "evidence", "tags"]),
    });
    if (parsed.help) {
        io.stdout(COMMAND_HELP.queue);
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
    if (verdict !== undefined && !VERDICTS.includes(verdict)) {
        throw new UsageError(`--verdict must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(verdict)}`);
    }
    const reverted = parsed.flags.reverted ? true : parsed.flags["no-reverted"] ? false : undefined;
    const { simRoot: root, worktreeRoot } = projectRoots(parsed.flags.project ?? globalProject, io.cwd);
    await withProjectLock(root, () => {
        if (pid !== undefined) {
            const ledger = loadLedger(root);
            resolveId(ledger, pid);
        }
        const queue = loadQueue(root);
        const gitProv = resolveQueueGitProvenance(worktreeRoot, {
            baseCommit: parsed.flags["base-commit"],
            tipCommit: parsed.flags["tip-commit"],
        }, queue.items);
        const res = enqueueAttempt(queue, {
            pid,
            name,
            what: parsed.flags.what,
            predicted: parsed.flags.predicted,
            observed: parsed.flags.observed,
            verdict,
            reopen: Boolean(parsed.flags.reopen),
            reverted,
            files: parsed.flags.files ?? [],
            evidence: parsed.flags.evidence ?? [],
            tags: splitCsv(parsed.flags.tags ?? []),
            harness: parsed.flags.harness !== undefined ? parsed.flags.harness : (io.env.SIM_HARNESS ?? ""),
            model: parsed.flags.model !== undefined ? parsed.flags.model : (io.env.SIM_MODEL ?? ""),
            timestamp: parsed.flags.timestamp,
            ...gitProv,
        });
        saveQueue(root, queue);
        for (const w of res.warnings) {
            printErr(io, `warning: ${w}`);
        }
        const target = res.item.problem_id ? `-> ${res.item.problem_id}` : `new: ${res.item.name}`;
        const state = res.item.verdict ?? "awaiting feedback";
        printLine(io, `Queued ${res.item.id} (${target} | ${state})`);
    });
    return 0;
}
async function cmdPromote(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["skills", "dismiss", "continue", "no-git", "json", "strict", "reverted", "no-reverted", "reopen"]),
        strings: new Set([
            "skill",
            "problem-id",
            "name",
            "what",
            "predicted",
            "observed",
            "verdict",
            "harness",
            "model",
            "timestamp",
        ]),
        multi: new Set(["files", "evidence", "tags"]),
    });
    if (parsed.help) {
        io.stdout(COMMAND_HELP.promote);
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
    const useGit = !parsed.flags["no-git"];
    const hasQueueTarget = qid !== undefined;
    const hasSkillTarget = skillsAll || skill !== undefined;
    if (!hasQueueTarget && !hasSkillTarget) {
        throw new UsageError("usage: sim promote <Q#> [--dismiss] ... | sim promote --skills | sim promote --skill <stem> [--dismiss]");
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
    if (continueOp && !useGit) {
        throw new UsageError("cannot combine --continue with --no-git");
    }
    const { simRoot, worktreeRoot } = projectRoots(parsed.flags.project ?? globalProject, io.cwd);
    if (hasQueueTarget) {
        const canonicalQid = canonicalQueueId(qid);
        if (parsed.flags.reverted && parsed.flags["no-reverted"]) {
            throw new UsageError("pass either --reverted or --no-reverted, not both");
        }
        const overridePid = parsed.flags["problem-id"];
        const overrideName = parsed.flags.name;
        if (overridePid !== undefined && overrideName !== undefined) {
            throw new UsageError("pass either --problem-id or --name, not both");
        }
        const overrideVerdict = parsed.flags.verdict;
        if (overrideVerdict !== undefined && !VERDICTS.includes(overrideVerdict)) {
            throw new UsageError(`--verdict must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(overrideVerdict)}`);
        }
        const overrideReverted = parsed.flags.reverted ? true : parsed.flags["no-reverted"] ? false : undefined;
        const explicitOverrides = {
            ...(overridePid !== undefined ? { problem_id: overridePid } : {}),
            ...(overrideName !== undefined ? { name: overrideName } : {}),
            ...(parsed.flags.what !== undefined ? { what: parsed.flags.what } : {}),
            ...(parsed.flags.predicted !== undefined ? { predicted: parsed.flags.predicted } : {}),
            ...(parsed.flags.observed !== undefined ? { observed: parsed.flags.observed } : {}),
            ...(overrideVerdict !== undefined ? { verdict: overrideVerdict } : {}),
            ...(overrideReverted !== undefined ? { reverted: overrideReverted } : {}),
            ...(parsed.flags.reopen ? { reopen: true } : {}),
            ...(parsed.flags.files !== undefined ? { files: parsed.flags.files } : {}),
            ...(parsed.flags.evidence !== undefined ? { evidence: parsed.flags.evidence } : {}),
            ...(parsed.flags.tags !== undefined ? { tags: splitCsv(parsed.flags.tags) } : {}),
            ...(parsed.flags.harness !== undefined ? { harness: parsed.flags.harness } : {}),
            ...(parsed.flags.model !== undefined ? { model: parsed.flags.model } : {}),
            ...(parsed.flags.timestamp !== undefined ? { timestamp: parsed.flags.timestamp } : {}),
        };
        const buildLogInput = (item, ov) => {
            const targetPid = ov.problem_id ?? (ov.name !== undefined ? undefined : item.problem_id);
            const targetName = ov.name ?? (ov.problem_id !== undefined ? undefined : item.name);
            const what = ov.what !== undefined ? ov.what : item.what;
            const predicted = ov.predicted !== undefined ? ov.predicted : item.predicted;
            const observed = ov.observed !== undefined ? ov.observed : item.observed ?? "";
            const verdict = ov.verdict !== undefined ? ov.verdict : item.verdict ?? "";
            if (!observed.trim()) {
                throw new SimError(`--observed is required to promote ${item.id} (currently awaiting feedback)`);
            }
            if (!verdict.trim()) {
                throw new SimError(`--verdict is required to promote ${item.id} (currently awaiting feedback)`);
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
                harness: ov.harness !== undefined ? ov.harness : item.harness || io.env.SIM_HARNESS || "",
                model: ov.model !== undefined ? ov.model : item.model || io.env.SIM_MODEL || "",
                timestamp: ov.timestamp !== undefined ? ov.timestamp : item.timestamp || undefined,
            };
        };
        if (continueOp) {
            await withProjectLock(simRoot, () => {
                const queue = loadQueue(simRoot);
                const item = getQueueItem(queue, canonicalQid);
                const pendingOp = item.pending_git_op;
                if (!pendingOp) {
                    throw new SimError(`${item.id} has no pending git conflict to continue; run \`sim promote ${item.id}\` without --continue`);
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
                    throw new SimError(`${pendingOp.kind} for ${item.id} appears to have been aborted; re-run \`sim promote ${item.id}\` without --continue`);
                }
                applyQueueRemap(queue, gitRes.remappedCommits);
                if (effectiveDismiss) {
                    removeQueueItem(queue, canonicalQid);
                    saveQueue(simRoot, queue);
                    printLine(io, `Dismissed ${item.id}`);
                    for (const n of gitRes.notes) {
                        printLine(io, `  git: ${n}`);
                    }
                    return;
                }
                const ledger = loadLedger(simRoot);
                const res = logAttempt(ledger, logInput);
                saveLedger(simRoot, ledger);
                removeQueueItem(queue, canonicalQid);
                saveQueue(simRoot, queue);
                for (const w of res.warnings) {
                    printErr(io, `warning: ${w}`);
                }
                const reopenedNote = res.reopened ? " (reopened)" : "";
                const revertedNote = res.attempt.reverted ? " (reverted)" : "";
                const verb = res.created ? "Created" : "Updated";
                printLine(io, `Promoted ${item.id} -> ${verb} ${res.problem.id}${reopenedNote}: attempt ${res.attempt.attempt} ${res.attempt.verdict}${revertedNote}`);
                for (const n of gitRes.notes) {
                    printLine(io, `  git: ${n}`);
                }
            });
            return 0;
        }
        if (dismiss) {
            await withProjectLock(simRoot, () => {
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
                printLine(io, `Dismissed ${item.id}`);
                for (const n of gitRes.notes) {
                    printLine(io, `  git: ${n}`);
                }
            });
            return 0;
        }
        await withProjectLock(simRoot, () => {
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
            for (const w of res.warnings) {
                printErr(io, `warning: ${w}`);
            }
            const reopenedNote = res.reopened ? " (reopened)" : "";
            const revertedNote = res.attempt.reverted ? " (reverted)" : "";
            const verb = res.created ? "Created" : "Updated";
            printLine(io, `Promoted ${item.id} -> ${verb} ${res.problem.id}${reopenedNote}: attempt ${res.attempt.attempt} ${res.attempt.verdict}${revertedNote}`);
            for (const n of gitRes.notes) {
                printLine(io, `  git: ${n}`);
            }
        });
        return 0;
    }
    // Skill draft promotion or dismissal
    if (dismiss) {
        if (!skill) {
            throw new UsageError("pass --skill <stem> with --dismiss (cannot bulk-dismiss with --skills)");
        }
        const rel = await withProjectLock(simRoot, () => dismissSkillDraft(worktreeRoot, skill));
        printLine(io, `Dismissed ${rel}`);
        return 0;
    }
    const strict = Boolean(parsed.flags.strict);
    const asJson = Boolean(parsed.flags.json);
    const { cfg, report } = await withProjectLock(simRoot, () => {
        const loaded = loadConfig(simRoot);
        return { cfg: loaded, report: checkTools(worktreeRoot, loaded, { promote: true, skill }) };
    });
    if (asJson) {
        printLine(io, JSON.stringify(report.toDict(), null, 2));
    }
    else {
        printLine(io, formatToolReport(report));
    }
    if (report.ok)
        return 0;
    if ((cfg.tool_gate_mode === "warn" || cfg.tool_gate_mode === "off") && !strict) {
        return 0;
    }
    return 1;
}
// --------------------------------------------------------------------------- entrypoint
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
            io.stdout(HELP_MAIN);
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
        io.stderr(HELP_MAIN);
        return 2;
    }
    const command = argv[i];
    const rest = argv.slice(i + 1);
    try {
        switch (command) {
            case "init":
                return await cmdInit(rest, globalProject, io);
            case "queue":
                return await cmdQueue(rest, globalProject, io);
            case "promote":
                return await cmdPromote(rest, globalProject, io);
            case "archive":
                return await cmdArchive(rest, globalProject, io);
            case "consolidate":
                return await cmdConsolidate(rest, globalProject, io);
            case "summary":
                return await cmdSummary(rest, globalProject, io);
            case "find":
                return await cmdFind(rest, globalProject, io);
            case "check-tools":
                return await cmdCheckTools(rest, globalProject, io);
            default:
                throw new UsageError(`unknown command ${JSON.stringify(command)}; run \`sim --help\``);
        }
    }
    catch (err) {
        if (err instanceof SimError) {
            printErr(io, err.message);
            return 2;
        }
        throw err;
    }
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
    runCli(process.argv.slice(2))
        .then((code) => {
        process.exitCode = code;
    })
        .catch((err) => {
        process.stderr.write(`sim: ${err?.message ?? String(err)}\n`);
        process.exitCode = 2;
    });
}
