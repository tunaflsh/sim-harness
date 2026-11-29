#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { CONFIG_FILE, defaultConfig, findProjectRoot, isInitialized, LEDGER_FILE, ledgerPath, loadConfig, SIM_DIR, SimError, TOOL_GATE_MODES, validateConfig, VCS_MODES, VERSION, withProjectLock, writeConfig, } from "./config.js";
import { archiveProblem, canonicalId, find, getProblem, importBatch, loadLedger, logAttempt, merge, newLedger, renderFind, renderShow, renderSummary, resolveId, ruleOut, saveLedger, unarchiveProblem, VERDICTS, } from "./ledger.js";
import { configureVcs, contextWarnings, installGitHook, syncAll, SyncError } from "./sync.js";
import { checkTools, formatToolReport } from "./tool-gate.js";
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
  init               Create or reconfigure .sim/ and sync instruction files
  log                Record an evaluated attempt (creates P# only here)
  rule-out           Add a distilled 1-line dead end to P#
  archive            Archive P# out of the default briefing
  unarchive          Restore an archived P# back to the briefing
  merge              Merge duplicate problem SRC into DST
  import             Atomically validate, deduplicate, and bulk-import a JSON batch
  summary            Print the full agent-first briefing (pull path)
  show               Show full history of one problem
  find               Search problems and attempts
  check-tools        Verify scripts in tools_dir have matching SKILL.md docs
  install-git-hook   Idempotently install staged tool-gate pre-commit hook
  sync               Re-sync managed blocks into configured sync_targets

Global options:
  -C, --project DIR  Project root (default: nearest parent with .sim/config.json)
  --version          Print version
  -h, --help         Show help (or \`sim <command> -h\`)
`;
const COMMAND_HELP = {
    init: `Usage: sim init [options]
  --project-name NAME
  --meta-fields KEY...        Optional meta keys (space/comma separated)
  --tools-dir DIR             Tools directory ('' disables the tool gate)
  --skills-dir DIR            Skills directory (default: .agents/skills)
  --tool-gate-mode MODE       enforce | warn | off
  --summary-budget-chars N    Soft budget for Push-Index compression (default: 3500)
  --push-max-chars N          Hard cap for synced blocks (default: 0 = static pointer; e.g. 6000 for pushed snapshot)
  --auto-sync / --no-auto-sync
  --vcs-mode MODE             tracked | local
  --sync-target PATH[:MODE]   Repeatable; MODE is fenced (default) or standalone
  -i, --interactive           Ask the 4 tailoring questions (requires a TTY)
  --force                     Reset config to defaults (+flags); ledger is kept
`,
    log: `Usage: sim log (--id P# | --name "...") --hypothesis "..." --change "..."
               --predicted "..." --observed "..." --verdict falsified|partial|fixed|regressed
               [--reopen] [--reverted] [--files ...] [--evidence ...] [--tags ...]
               [--meta KEY=VALUE ...] [--harness NAME] [--model NAME]
`,
    "rule-out": `Usage: sim rule-out <P#> <concise dead end...>
`,
    archive: `Usage: sim archive <P#>
`,
    unarchive: `Usage: sim unarchive <P#>
`,
    merge: `Usage: sim merge <src_id> <dst_id>
`,
    import: `Usage: sim import <batch.json | -> [--dry-run] [--archive-resolved] [--json]
`,
    summary: `Usage: sim summary [--focus P#] [--tag TAG] [--budget N]
`,
    show: `Usage: sim show <P#> [--json]
`,
    find: `Usage: sim find [query...] [--tag TAG] [--verdict V] [--include-archived] [--json]
`,
    "check-tools": `Usage: sim check-tools [--staged] [--strict] [--json] [--no-sync]
`,
    "install-git-hook": `Usage: sim install-git-hook
`,
    sync: `Usage: sim sync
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
function parseTarget(spec) {
    const trimmed = spec.trim();
    const idx = trimmed.lastIndexOf(":");
    if (idx !== -1) {
        const mode = trimmed.slice(idx + 1);
        if (!mode.includes("/") && !mode.includes("\\")) {
            return { path: trimmed.slice(0, idx).trim(), mode: mode.trim() };
        }
    }
    return { path: trimmed, mode: "fenced" };
}
function projectRoot(projectArg, cwd) {
    if (projectArg !== undefined) {
        const root = path.resolve(cwd, projectArg);
        if (!isInitialized(root)) {
            throw new SimError(`${root} is not a sim-harness project (run \`sim init\` there first)`);
        }
        return root;
    }
    const root = findProjectRoot(cwd);
    if (root === null) {
        throw new SimError("no .sim/config.json found in this directory or any parent; run `sim init` first");
    }
    return root;
}
function warnContext(io, root, cfg, paths) {
    for (const msg of contextWarnings(root, cfg, paths)) {
        printErr(io, `warning: ${msg}`);
    }
}
function autoSync(io, root, cfg, ledger, quiet = false, wrote = true) {
    if (!cfg.auto_sync_on_write) {
        return;
    }
    let results;
    try {
        results = syncAll(root, cfg, ledger);
    }
    catch (err) {
        if (!(err instanceof SimError))
            throw err;
        const partial = err instanceof SyncError && err.results ? err.results.filter(([, s]) => !s.startsWith("error:")) : [];
        results = partial;
        const saved = wrote ? `the change WAS saved to ${SIM_DIR}/${LEDGER_FILE} (do not repeat it), but ` : "";
        printErr(io, `warning: ${saved}${err.message}. Fix the file(s), then run \`sim sync\`.`);
    }
    if (quiet)
        return;
    const changed = results.filter(([, status]) => status !== "unchanged");
    for (const [p, status] of changed) {
        printLine(io, `synced ${p} (${status})`);
    }
    if (changed.length > 0) {
        warnContext(io, root, cfg, changed.map(([p]) => p));
    }
}
function syncReporting(io, root, cfg, ledger) {
    let results;
    let failed = false;
    try {
        results = syncAll(root, cfg, ledger);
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
    warnContext(io, root, cfg);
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
function parseBoolAnswer(ans, what) {
    const low = ans.trim().toLowerCase();
    if (["y", "yes", "true", "1"].includes(low))
        return true;
    if (["n", "no", "false", "0"].includes(low))
        return false;
    throw new SimError(`${what} must be y/n, got ${JSON.stringify(ans)}`);
}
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
        printLine(io, "sim-harness init — 4 quick questions (Enter keeps the [default]).\n");
        const meta = await ask("1. Optional meta fields to tag problems with (comma-separated, e.g. reference,repro,metric)", cfg.meta_fields.join(",") || "none");
        cfg.meta_fields = meta.toLowerCase() === "none" ? [] : splitCsv([meta]);
        const toolsDir = await ask("2a. Tools directory ('none' disables the tool gate)", cfg.tools_dir || "none");
        cfg.tools_dir = toolsDir.toLowerCase() === "none" ? "" : toolsDir;
        cfg.skills_dir = await ask("2b. Skills directory", cfg.skills_dir);
        cfg.tool_gate_mode = (await ask("2c. Tool gate mode (enforce/warn/off)", cfg.tool_gate_mode));
        const budgetStr = await ask("3a. Summary budget (chars)", String(cfg.summary_budget_chars));
        if (!/^-?\d+$/.test(budgetStr)) {
            throw new SimError(`summary budget must be an integer, got ${JSON.stringify(budgetStr)}`);
        }
        cfg.summary_budget_chars = Number.parseInt(budgetStr, 10);
        const capStr = await ask("3b. Hard cap for the block synced into instruction files (chars, 0 = static `sim summary` pointer for prompt caching)", String(cfg.push_max_chars));
        if (!/^-?\d+$/.test(capStr)) {
            throw new SimError(`push cap must be an integer, got ${JSON.stringify(capStr)}`);
        }
        cfg.push_max_chars = Number.parseInt(capStr, 10);
        const autoStr = await ask("3c. Auto-sync instruction files on every write (y/n)", cfg.auto_sync_on_write ? "y" : "n");
        cfg.auto_sync_on_write = parseBoolAnswer(autoStr, "auto-sync");
        cfg.vcs_mode = (await ask("4a. VCS mode (tracked = commit .sim/, local = .git/info/exclude)", cfg.vcs_mode));
        const defaultTargets = cfg.sync_targets.map((t) => `${t.path}:${t.mode}`).join(",") || "none";
        const targetsStr = await ask("4b. Sync targets (comma-separated path[:fenced|standalone], or 'none')", defaultTargets);
        cfg.sync_targets =
            targetsStr.toLowerCase() === "none" ? [] : splitCsv([targetsStr]).map((t) => parseTarget(t));
        return cfg;
    }
    finally {
        rl?.close();
    }
}
// --------------------------------------------------------------------------- command handlers
async function cmdInit(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["auto-sync", "no-auto-sync", "interactive", "force"]),
        strings: new Set([
            "project-name",
            "tools-dir",
            "skills-dir",
            "tool-gate-mode",
            "summary-budget-chars",
            "push-max-chars",
            "vcs-mode",
        ]),
        repeatableStrings: new Set(["sync-target"]),
        multi: new Set(["meta-fields"]),
        allowEmptyMulti: new Set(["meta-fields"]),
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
    const force = Boolean(parsed.flags.force);
    const applyInitFlags = (base) => {
        const cfg = {
            ...base,
            meta_fields: [...base.meta_fields],
            tools_ignore: [...base.tools_ignore],
            sync_targets: base.sync_targets.map((t) => ({ ...t })),
        };
        if (parsed.flags["project-name"] !== undefined) {
            cfg.project = parsed.flags["project-name"];
        }
        if (parsed.flags["meta-fields"] !== undefined) {
            cfg.meta_fields = splitCsv(parsed.flags["meta-fields"]);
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
        if (parsed.flags["push-max-chars"] !== undefined) {
            cfg.push_max_chars = parseIntStrict(parsed.flags["push-max-chars"], "--push-max-chars");
        }
        if (parsed.flags["auto-sync"] && parsed.flags["no-auto-sync"]) {
            throw new UsageError("pass either --auto-sync or --no-auto-sync, not both");
        }
        if (parsed.flags["auto-sync"]) {
            cfg.auto_sync_on_write = true;
        }
        else if (parsed.flags["no-auto-sync"]) {
            cfg.auto_sync_on_write = false;
        }
        if (parsed.flags["vcs-mode"] !== undefined) {
            const mode = parsed.flags["vcs-mode"];
            if (!VCS_MODES.includes(mode)) {
                throw new UsageError(`--vcs-mode must be one of ${VCS_MODES.join(", ")}`);
            }
            cfg.vcs_mode = mode;
        }
        if (parsed.flags["sync-target"] !== undefined) {
            cfg.sync_targets = parsed.flags["sync-target"].map(parseTarget);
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
        let ledger;
        let created;
        if (fs.existsSync(lpath)) {
            ledger = loadLedger(root); // validate before writing config; never clobber
            created = false;
        }
        else {
            ledger = newLedger(cfg.project);
            created = true;
        }
        const savedCfg = writeConfig(root, cfg);
        if (created) {
            saveLedger(root, ledger);
        }
        const vcsMsgs = configureVcs(root, savedCfg.vcs_mode);
        const { results, failed } = syncReporting(io, root, savedCfg, ledger);
        return { existing, created, vcsMsgs, results, failed };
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
    return outcome.failed ? 2 : 0;
}
async function cmdLog(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["reverted", "reopen"]),
        strings: new Set([
            "id",
            "name",
            "hypothesis",
            "change",
            "predicted",
            "observed",
            "verdict",
            "harness",
            "model",
        ]),
        multi: new Set(["files", "evidence", "tags", "meta"]),
    });
    if (parsed.help) {
        io.stdout(COMMAND_HELP.log);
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
    const required = ["hypothesis", "change", "predicted", "observed", "verdict"];
    for (const req of required) {
        if (parsed.flags[req] === undefined) {
            throw new UsageError(`--${req} is required`);
        }
    }
    const verdict = parsed.flags.verdict;
    if (!VERDICTS.includes(verdict)) {
        throw new UsageError(`--verdict must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(verdict)}`);
    }
    const root = projectRoot(parsed.flags.project ?? globalProject, io.cwd);
    await withProjectLock(root, () => {
        const cfg = loadConfig(root);
        const ledger = loadLedger(root);
        const res = logAttempt(ledger, {
            pid,
            name,
            hypothesis: parsed.flags.hypothesis,
            change: parsed.flags.change,
            predicted: parsed.flags.predicted,
            observed: parsed.flags.observed,
            verdict,
            reopen: Boolean(parsed.flags.reopen),
            reverted: Boolean(parsed.flags.reverted),
            files: parsed.flags.files ?? [],
            evidence: parsed.flags.evidence ?? [],
            tags: splitCsv(parsed.flags.tags ?? []),
            meta: parsed.flags.meta ?? [],
            harness: parsed.flags.harness !== undefined ? parsed.flags.harness : (io.env.SIM_HARNESS ?? ""),
            model: parsed.flags.model !== undefined ? parsed.flags.model : (io.env.SIM_MODEL ?? ""),
            metaFields: cfg.meta_fields,
        });
        saveLedger(root, ledger);
        for (const w of res.warnings) {
            printErr(io, `warning: ${w}`);
        }
        const via = res.resolvedFrom ? ` (via alias ${res.resolvedFrom})` : "";
        const reopenedNote = res.reopened ? " (reopened)" : "";
        const what = res.created ? "Created" : "Updated";
        printLine(io, `${what} ${res.problem.id}${via}${reopenedNote}: attempt ${res.attempt.attempt} ${res.attempt.verdict}`);
        autoSync(io, root, cfg, ledger);
    });
    return 0;
}
async function cmdRuleOut(args, globalProject, io) {
    const parsed = parseSubArgs(args, {});
    if (parsed.help) {
        io.stdout(COMMAND_HELP["rule-out"]);
        return 0;
    }
    if (parsed.positionals.length < 2) {
        throw new UsageError("usage: sim rule-out <P#> <text...>");
    }
    const [pid, ...rest] = parsed.positionals;
    const root = projectRoot(parsed.flags.project ?? globalProject, io.cwd);
    await withProjectLock(root, () => {
        const cfg = loadConfig(root);
        const ledger = loadLedger(root);
        const { problem, added } = ruleOut(ledger, pid, rest.join(" "));
        if (added) {
            saveLedger(root, ledger);
            printLine(io, `${problem.id}: ruled out (${problem.ruled_out.length} total)`);
        }
        else {
            printLine(io, `${problem.id}: already ruled out (unchanged)`);
        }
        autoSync(io, root, cfg, ledger, false, added);
    });
    return 0;
}
async function cmdArchiveToggle(archived, args, globalProject, io) {
    const cmd = archived ? "archive" : "unarchive";
    const parsed = parseSubArgs(args, {});
    if (parsed.help) {
        io.stdout(COMMAND_HELP[cmd]);
        return 0;
    }
    if (parsed.positionals.length !== 1) {
        throw new UsageError(`usage: sim ${cmd} <P#>`);
    }
    const [pid] = parsed.positionals;
    const root = projectRoot(parsed.flags.project ?? globalProject, io.cwd);
    await withProjectLock(root, () => {
        const cfg = loadConfig(root);
        const ledger = loadLedger(root);
        const { problem, changed } = archived ? archiveProblem(ledger, pid) : unarchiveProblem(ledger, pid);
        if (changed) {
            saveLedger(root, ledger);
            printLine(io, `${problem.id}: ${archived ? "archived" : "unarchived"}`);
        }
        else {
            printLine(io, `${problem.id}: already ${archived ? "archived" : "unarchived"} (unchanged)`);
        }
        autoSync(io, root, cfg, ledger, false, changed);
    });
    return 0;
}
async function cmdMerge(args, globalProject, io) {
    const parsed = parseSubArgs(args, {});
    if (parsed.help) {
        io.stdout(COMMAND_HELP.merge);
        return 0;
    }
    if (parsed.positionals.length !== 2) {
        throw new UsageError("usage: sim merge <src_id> <dst_id>");
    }
    const [srcArg, dstArg] = parsed.positionals;
    const root = projectRoot(parsed.flags.project ?? globalProject, io.cwd);
    await withProjectLock(root, () => {
        const cfg = loadConfig(root);
        const ledger = loadLedger(root);
        const src = resolveId(ledger, srcArg);
        const dst = merge(ledger, srcArg, dstArg);
        saveLedger(root, ledger);
        printLine(io, `Merged ${src} into ${dst.id} (${dst.attempts.length} attempts); alias ${src} -> ${dst.id}`);
        autoSync(io, root, cfg, ledger);
    });
    return 0;
}
async function cmdImport(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["dry-run", "archive-resolved", "json"]),
    });
    if (parsed.help) {
        io.stdout(COMMAND_HELP.import);
        return 0;
    }
    if (parsed.positionals.length !== 1) {
        throw new UsageError("usage: sim import <batch.json | -> [--dry-run] [--archive-resolved] [--json]");
    }
    const batchArg = parsed.positionals[0];
    const dryRun = Boolean(parsed.flags["dry-run"]);
    const archiveResolved = Boolean(parsed.flags["archive-resolved"]);
    const asJson = Boolean(parsed.flags.json);
    let rawText;
    if (batchArg === "-") {
        rawText = io.readStdin ? io.readStdin() : fs.readFileSync(0, "utf8");
    }
    else {
        const resolvedBatch = path.resolve(io.cwd, batchArg);
        if (!fs.existsSync(resolvedBatch) || !fs.statSync(resolvedBatch).isFile()) {
            throw new SimError(`batch file not found: ${batchArg}`);
        }
        rawText = fs.readFileSync(resolvedBatch, "utf8");
    }
    let rawBatch;
    try {
        rawBatch = JSON.parse(rawText);
    }
    catch (err) {
        throw new SimError(`${batchArg} is not valid JSON: ${err.message}`);
    }
    const root = projectRoot(parsed.flags.project ?? globalProject, io.cwd);
    const applyAndReport = (ledger, cfg) => {
        const res = importBatch(ledger, rawBatch, {
            archiveResolved,
            metaFields: cfg.meta_fields,
        });
        for (const w of res.warnings) {
            printErr(io, `warning: ${w}`);
        }
        return res;
    };
    if (dryRun) {
        const cfg = loadConfig(root);
        const ledger = loadLedger(root);
        const res = applyAndReport(ledger, cfg);
        const summaryObj = {
            dry_run: true,
            problems_created: res.problems_created,
            problems_updated: res.problems_updated,
            attempts_added: res.attempts_added,
            attempts_skipped: res.attempts_skipped,
            ruled_out_added: res.ruled_out_added,
            ruled_out_skipped: res.ruled_out_skipped,
            archived_count: res.archived_count,
            problem_ids: res.problem_ids,
        };
        if (asJson) {
            printLine(io, JSON.stringify(summaryObj, null, 2));
        }
        else {
            printLine(io, `Dry-run import: ${res.problems_created} created, ${res.problems_updated} updated, ` +
                `${res.attempts_added} attempt(s) added (${res.attempts_skipped} skipped), ` +
                `${res.ruled_out_added} ruled-out added (${res.ruled_out_skipped} skipped), ` +
                `${res.archived_count} archived (no files modified)`);
        }
        return 0;
    }
    await withProjectLock(root, () => {
        const cfg = loadConfig(root);
        const ledger = loadLedger(root);
        const res = applyAndReport(ledger, cfg);
        const changed = res.problems_created > 0 || res.problems_updated > 0;
        if (changed) {
            saveLedger(root, res.ledger);
        }
        const summaryObj = {
            dry_run: false,
            problems_created: res.problems_created,
            problems_updated: res.problems_updated,
            attempts_added: res.attempts_added,
            attempts_skipped: res.attempts_skipped,
            ruled_out_added: res.ruled_out_added,
            ruled_out_skipped: res.ruled_out_skipped,
            archived_count: res.archived_count,
            problem_ids: res.problem_ids,
        };
        if (asJson) {
            printLine(io, JSON.stringify(summaryObj, null, 2));
        }
        else {
            printLine(io, `Imported: ${res.problems_created} created, ${res.problems_updated} updated, ` +
                `${res.attempts_added} attempt(s) added (${res.attempts_skipped} skipped), ` +
                `${res.ruled_out_added} ruled-out added (${res.ruled_out_skipped} skipped), ` +
                `${res.archived_count} archived`);
        }
        autoSync(io, root, cfg, res.ledger, asJson, changed);
    });
    return 0;
}
async function cmdSync(args, globalProject, io) {
    const parsed = parseSubArgs(args, {});
    if (parsed.help) {
        io.stdout(COMMAND_HELP.sync);
        return 0;
    }
    if (parsed.positionals.length > 0) {
        throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
    }
    const root = projectRoot(parsed.flags.project ?? globalProject, io.cwd);
    const { results, failed } = await withProjectLock(root, () => syncReporting(io, root, loadConfig(root)));
    for (const [p, status] of results) {
        printLine(io, `${p}: ${status}`);
    }
    return failed ? 2 : 0;
}
async function cmdSummary(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        strings: new Set(["budget"]),
        repeatableStrings: new Set(["focus", "tag"]),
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
    const tools = checkTools(root, cfg);
    io.stdout(renderSummary(ledger, cfg, tools, {
        focus: splitCsv(parsed.flags.focus ?? []),
        tags: splitCsv(parsed.flags.tag ?? []),
        budget,
    }));
    return 0;
}
async function cmdShow(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["json"]),
    });
    if (parsed.help) {
        io.stdout(COMMAND_HELP.show);
        return 0;
    }
    if (parsed.positionals.length !== 1) {
        throw new UsageError("usage: sim show <P#> [--json]");
    }
    const [pid] = parsed.positionals;
    const root = projectRoot(parsed.flags.project ?? globalProject, io.cwd);
    const ledger = loadLedger(root);
    const p = getProblem(ledger, pid);
    if (parsed.flags.json) {
        printLine(io, JSON.stringify(p, null, 2));
        return 0;
    }
    const asked = canonicalId(pid);
    if (asked !== p.id) {
        printLine(io, `(${asked} is an alias of ${p.id})`);
    }
    io.stdout(renderShow(ledger, p));
    return 0;
}
async function cmdFind(args, globalProject, io) {
    const parsed = parseSubArgs(args, {
        booleans: new Set(["include-archived", "json"]),
        repeatableStrings: new Set(["tag", "verdict"]),
    });
    if (parsed.help) {
        io.stdout(COMMAND_HELP.find);
        return 0;
    }
    const root = projectRoot(parsed.flags.project ?? globalProject, io.cwd);
    const ledger = loadLedger(root);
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
        booleans: new Set(["json", "strict", "no-sync", "staged"]),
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
    const noSync = Boolean(parsed.flags["no-sync"]) || staged; // staged pre-commit checks never dirty synced files
    const root = projectRoot(parsed.flags.project ?? globalProject, io.cwd);
    let cfg;
    let report;
    if (!noSync) {
        const res = await withProjectLock(root, () => {
            const lockedCfg = loadConfig(root);
            const lockedReport = checkTools(root, lockedCfg, { staged });
            if (asJson) {
                printLine(io, JSON.stringify(lockedReport.toDict(), null, 2));
            }
            else {
                printLine(io, formatToolReport(lockedReport));
            }
            autoSync(io, root, lockedCfg, loadLedger(root), asJson, false);
            return { cfg: lockedCfg, report: lockedReport };
        });
        cfg = res.cfg;
        report = res.report;
    }
    else {
        cfg = loadConfig(root);
        report = checkTools(root, cfg, { staged });
        if (asJson) {
            printLine(io, JSON.stringify(report.toDict(), null, 2));
        }
        else {
            printLine(io, formatToolReport(report));
        }
    }
    if (report.ok)
        return 0;
    if ((cfg.tool_gate_mode === "warn" || cfg.tool_gate_mode === "off") && !strict) {
        return 0;
    }
    return 1;
}
async function cmdInstallGitHook(args, globalProject, io) {
    const parsed = parseSubArgs(args, {});
    if (parsed.help) {
        io.stdout(COMMAND_HELP["install-git-hook"]);
        return 0;
    }
    if (parsed.positionals.length > 0) {
        throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
    }
    const root = projectRoot(parsed.flags.project ?? globalProject, io.cwd);
    const res = installGitHook(root);
    printLine(io, `pre-commit hook: ${path.relative(root, res.path) || res.path} (${res.status})`);
    return 0;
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
            case "log":
                return await cmdLog(rest, globalProject, io);
            case "rule-out":
                return await cmdRuleOut(rest, globalProject, io);
            case "archive":
                return await cmdArchiveToggle(true, rest, globalProject, io);
            case "unarchive":
                return await cmdArchiveToggle(false, rest, globalProject, io);
            case "merge":
                return await cmdMerge(rest, globalProject, io);
            case "import":
                return await cmdImport(rest, globalProject, io);
            case "summary":
                return await cmdSummary(rest, globalProject, io);
            case "show":
                return await cmdShow(rest, globalProject, io);
            case "find":
                return await cmdFind(rest, globalProject, io);
            case "check-tools":
                return await cmdCheckTools(rest, globalProject, io);
            case "install-git-hook":
                return await cmdInstallGitHook(rest, globalProject, io);
            case "sync":
                return await cmdSync(rest, globalProject, io);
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
