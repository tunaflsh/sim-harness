#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CONFIG_FILE,
  defaultConfig,
  findProjectRoot,
  isInitialized,
  LEDGER_FILE,
  ledgerPath,
  loadConfig,
  SIM_DIR,
  SimError,
  TOOL_GATE_MODES,
  validateConfig,
  VCS_MODES,
  VERSION,
  withProjectLock,
  writeConfig,
  type SimConfig,
  type SyncTarget,
} from "./config.js";
import {
  archiveProblem,
  canonicalId,
  find,
  getProblem,
  importBatch,
  loadLedger,
  logAttempt,
  merge,
  newLedger,
  renderFind,
  renderShow,
  renderSummary,
  resolveId,
  saveLedger,
  unarchiveProblem,
  VERDICTS,
  type Ledger,
} from "./ledger.js";
import { configureVcs, contextWarnings, installGitHook, syncAll, SyncError } from "./sync.js";
import { checkTools, formatToolReport } from "./tool-gate.js";

export const SIM_TOOL_NAME = "sim";

export const SIM_ACTIONS = [
  "init",
  "summary",
  "log",
  "show",
  "find",
  "archive",
  "unarchive",
  "merge",
  "import",
  "check_tools",
  "install_git_hook",
  "sync",
] as const;

export type SimAction = (typeof SIM_ACTIONS)[number];

export const SIM_TOOL_DESCRIPTION =
  "Self-Improvement Memory (SIM) ledger of evaluated attempts and tools/ -> SKILL.md gate. " +
  "Pass workspace root as `cwd` on every call. Run action='summary' at task start and after compaction; " +
  "record tested outcomes with action='log' (falsified defaults reverted=true; pass reverted=false to opt out).";

export const SIM_TOOL_INPUT_SCHEMA = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: [...SIM_ACTIONS],
      description: "Operation to perform.",
    },
    cwd: {
      type: "string",
      description: "Workspace/project directory (defaults to process.cwd()).",
    },
    // Shared identifiers & log fields
    id: { type: "string", description: "Problem ID (P#, follows aliases) for log/show/archive/unarchive." },
    name: { type: "string", description: "Problem title for log (reuses normalized match or creates P#)." },
    what: { type: "string", description: "What was tried and why (required for log)." },
    observed: { type: "string", description: "Observed outcome (required for log)." },
    verdict: {
      type: "string",
      enum: [...VERDICTS],
      description: "Evaluated outcome for log (or single-verdict filter for find).",
    },
    predicted: { type: "string", description: "Optional predicted outcome for log." },
    reverted: {
      type: "boolean",
      description: "Whether changes were reverted (log default: true for falsified, false otherwise).",
    },
    reopen: { type: "boolean", description: "Unarchive an archived problem when logging against it." },
    files: { type: "array", items: { type: "string" }, description: "Modified/inspected files (log)." },
    evidence: { type: "array", items: { type: "string" }, description: "Paths to logs/diffs/captures (log)." },
    tags: { type: "array", items: { type: "string" }, description: "Tags (log, summary, find)." },
    meta: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "Key/value metadata (log).",
    },
    harness: { type: "string", description: "Optional harness audit tag (log)." },
    model: { type: "string", description: "Optional model audit tag (log)." },
    // summary / show / find
    focus: { type: "array", items: { type: "string" }, description: "Problem IDs to expand first (summary)." },
    budget: { type: "integer", description: "Soft char budget override (summary)." },
    query: { type: "string", description: "Search query terms (find)." },
    verdicts: { type: "array", items: { type: "string", enum: [...VERDICTS] }, description: "Filter verdicts (find)." },
    include_archived: { type: "boolean", description: "Include archived problems (find)." },
    json: { type: "boolean", description: "Return JSON output (show, find, import, check_tools)." },
    // merge
    src: { type: "string", description: "Source problem ID to merge from (merge)." },
    dst: { type: "string", description: "Destination problem ID to merge into (merge)." },
    // import
    batch: {
      type: "object",
      properties: {
        problems: {
          type: "array",
          items: { type: "object" },
        },
      },
      description: "Inline JSON batch ({ problems: [...] }) for import.",
    },
    batch_path: { type: "string", description: "Path to batch JSON file for import." },
    dry_run: { type: "boolean", description: "Validate import without modifying disk." },
    archive_resolved: { type: "boolean", description: "Archive imported problems whose latest verdict is fixed." },
    // check_tools
    staged: { type: "boolean", description: "Inspect only staged tools_dir files (check_tools)." },
    strict: { type: "boolean", description: "Fail on undocumented tools even in warn/off mode (check_tools)." },
    no_sync: { type: "boolean", description: "Skip auto-sync (check_tools)." },
    // init
    project_name: { type: "string", description: "Project name (init)." },
    meta_fields: { type: "array", items: { type: "string" }, description: "Configured meta keys (init)." },
    tools_dir: { type: "string", description: "Tools directory; '' disables tool gate (init)." },
    skills_dir: { type: "string", description: "Skills directory (init)." },
    tool_gate_mode: { type: "string", enum: [...TOOL_GATE_MODES], description: "Tool gate mode (init)." },
    summary_budget_chars: { type: "integer", description: "Summary soft budget in chars (init, default 16000)." },
    push_max_chars: { type: "integer", description: "Synced block hard cap (init, default 0 = static pointer)." },
    auto_sync: { type: "boolean", description: "Auto-sync instruction files on writes (init)." },
    vcs_mode: { type: "string", enum: [...VCS_MODES], description: "VCS mode: tracked | local (init)." },
    sync_targets: {
      type: "array",
      items: { type: "string" },
      description: "Sync targets as 'path[:mode]' strings (e.g. 'AGENTS.md:fenced') (init).",
    },
    force: { type: "boolean", description: "Reset config to defaults (+provided options); ledger kept (init)." },
  },
  required: ["action"],
} as const;

export const SIM_TOOL_DEFINITION = {
  name: SIM_TOOL_NAME,
  description: SIM_TOOL_DESCRIPTION,
  inputSchema: SIM_TOOL_INPUT_SCHEMA,
};

export interface SimToolResult {
  text: string;
  isError?: boolean;
}

// --------------------------------------------------------------------------- argument helpers

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asOptionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") {
    throw new SimError(`'${key}' must be a string`);
  }
  return v;
}

function asRequiredString(obj: Record<string, unknown>, key: string): string {
  const v = asOptionalString(obj, key);
  if (v === undefined || !v.trim()) {
    throw new SimError(`'${key}' is required and must be a non-empty string`);
  }
  return v;
}

function asOptionalBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") {
    throw new SimError(`'${key}' must be a boolean`);
  }
  return v;
}

function asOptionalInt(obj: Record<string, unknown>, key: string): number | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v)) {
    throw new SimError(`'${key}' must be an integer`);
  }
  return v;
}

function asOptionalStringArray(obj: Record<string, unknown>, key: string): string[] | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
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

function asOptionalMeta(obj: Record<string, unknown>, key: string): Record<string, string> | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (!isPlainObject(v)) {
    throw new SimError(`'${key}' must be an object of key/value pairs`);
  }
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    if (!k.trim()) {
      throw new SimError(`'${key}' keys must be non-empty`);
    }
    if (typeof val !== "string" && typeof val !== "number" && typeof val !== "boolean") {
      throw new SimError(`'${key}.${k}' must be a string, number, or boolean`);
    }
    out[k.trim()] = String(val).trim();
  }
  return out;
}

function parseTargetSpec(spec: unknown): SyncTarget {
  if (typeof spec === "string") {
    const trimmed = spec.trim();
    const idx = trimmed.lastIndexOf(":");
    if (idx !== -1) {
      const mode = trimmed.slice(idx + 1);
      if (!mode.includes("/") && !mode.includes("\\")) {
        return { path: trimmed.slice(0, idx).trim(), mode: mode.trim() as SyncTarget["mode"] };
      }
    }
    return { path: trimmed, mode: "fenced" };
  }
  if (isPlainObject(spec) && typeof spec.path === "string") {
    return {
      path: spec.path,
      mode: (spec.mode === undefined ? "fenced" : spec.mode) as SyncTarget["mode"],
    };
  }
  throw new SimError("each sync_targets entry must be a 'path[:mode]' string or { path, mode } object");
}

function resolveStartCwd(args: Record<string, unknown>, defaultCwd?: string): string {
  const raw = asOptionalString(args, "cwd");
  return path.resolve(raw && raw.trim() ? raw : defaultCwd ?? process.cwd());
}

function requireProjectRoot(cwd: string): string {
  const root = findProjectRoot(cwd);
  if (root === null) {
    throw new SimError(`no ${SIM_DIR}/${CONFIG_FILE} found in ${cwd} or any parent; run action 'init' first`);
  }
  return root;
}

function collectAutoSyncLines(
  root: string,
  cfg: SimConfig,
  ledger: Ledger,
  quiet: boolean,
  wrote: boolean,
): string[] {
  if (!cfg.auto_sync_on_write) return [];
  const lines: string[] = [];
  let results: Array<[string, string]> = [];
  try {
    results = syncAll(root, cfg, ledger);
  } catch (err) {
    if (!(err instanceof SimError)) throw err;
    results = err instanceof SyncError && err.results ? err.results.filter(([, s]) => !s.startsWith("error:")) : [];
    const saved = wrote ? `the change WAS saved to ${SIM_DIR}/${LEDGER_FILE} (do not repeat it), but ` : "";
    lines.push(`warning: ${saved}${err.message}. Fix the file(s), then run sync.`);
  }
  if (quiet) return lines;
  const changed = results.filter(([, status]) => status !== "unchanged");
  for (const [p, status] of changed) {
    lines.push(`synced ${p} (${status})`);
  }
  if (changed.length > 0) {
    for (const w of contextWarnings(
      root,
      cfg,
      changed.map(([p]) => p),
    )) {
      lines.push(`warning: ${w}`);
    }
  }
  return lines;
}

// --------------------------------------------------------------------------- action executor

export async function executeSimTool(
  rawArgs: unknown,
  options: { env?: NodeJS.ProcessEnv; defaultCwd?: string } = {},
): Promise<SimToolResult> {
  const env = options.env ?? process.env;
  try {
    if (!isPlainObject(rawArgs)) {
      throw new SimError("tool arguments must be a JSON object");
    }
    const action = asRequiredString(rawArgs, "action");
    if (!(SIM_ACTIONS as readonly string[]).includes(action)) {
      throw new SimError(`unknown action ${JSON.stringify(action)}; expected one of ${SIM_ACTIONS.join(", ")}`);
    }

    const cwd = resolveStartCwd(rawArgs, options.defaultCwd);

    switch (action as SimAction) {
      case "init": {
        if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
          throw new SimError(`${cwd} is not a directory`);
        }
        const force = asOptionalBoolean(rawArgs, "force") ?? false;
        const applyInitArgs = (base: SimConfig): SimConfig => {
          const cfg: SimConfig = {
            ...base,
            meta_fields: [...base.meta_fields],
            tools_ignore: [...base.tools_ignore],
            sync_targets: base.sync_targets.map((t) => ({ ...t })),
          };
          const projectName = asOptionalString(rawArgs, "project_name");
          if (projectName !== undefined) cfg.project = projectName;
          const metaFields = asOptionalStringArray(rawArgs, "meta_fields");
          if (metaFields !== undefined) cfg.meta_fields = metaFields;
          const toolsDir = asOptionalString(rawArgs, "tools_dir");
          if (toolsDir !== undefined) cfg.tools_dir = toolsDir;
          const skillsDir = asOptionalString(rawArgs, "skills_dir");
          if (skillsDir !== undefined) cfg.skills_dir = skillsDir;
          const gateMode = asOptionalString(rawArgs, "tool_gate_mode");
          if (gateMode !== undefined) {
            if (!(TOOL_GATE_MODES as readonly string[]).includes(gateMode)) {
              throw new SimError(`tool_gate_mode must be one of ${TOOL_GATE_MODES.join(", ")}`);
            }
            cfg.tool_gate_mode = gateMode as SimConfig["tool_gate_mode"];
          }
          const summaryBudget = asOptionalInt(rawArgs, "summary_budget_chars");
          if (summaryBudget !== undefined) cfg.summary_budget_chars = summaryBudget;
          const pushCap = asOptionalInt(rawArgs, "push_max_chars");
          if (pushCap !== undefined) cfg.push_max_chars = pushCap;
          const autoSyncFlag = asOptionalBoolean(rawArgs, "auto_sync");
          if (autoSyncFlag !== undefined) cfg.auto_sync_on_write = autoSyncFlag;
          const vcsMode = asOptionalString(rawArgs, "vcs_mode");
          if (vcsMode !== undefined) {
            if (!(VCS_MODES as readonly string[]).includes(vcsMode)) {
              throw new SimError(`vcs_mode must be one of ${VCS_MODES.join(", ")}`);
            }
            cfg.vcs_mode = vcsMode as SimConfig["vcs_mode"];
          }
          if (rawArgs.sync_targets !== undefined && rawArgs.sync_targets !== null) {
            if (!Array.isArray(rawArgs.sync_targets)) {
              throw new SimError("'sync_targets' must be a list");
            }
            cfg.sync_targets = rawArgs.sync_targets.map(parseTargetSpec);
          }
          return cfg;
        };

        // Validate options before creating `.sim/` for the lockfile.
        const previewExisting = isInitialized(cwd) && !force;
        validateConfig(applyInitArgs(previewExisting ? loadConfig(cwd) : defaultConfig(path.basename(cwd))));

        const outcome = await withProjectLock(cwd, () => {
          const existing = isInitialized(cwd) && !force;
          const cfg = validateConfig(applyInitArgs(existing ? loadConfig(cwd) : defaultConfig(path.basename(cwd))));
          const lpath = ledgerPath(cwd);
          let ledger: Ledger;
          let created: boolean;
          if (fs.existsSync(lpath)) {
            ledger = loadLedger(cwd);
            created = false;
          } else {
            ledger = newLedger(cfg.project);
            created = true;
          }
          const savedCfg = writeConfig(cwd, cfg);
          if (created) {
            saveLedger(cwd, ledger);
          }
          const vcsMsgs = configureVcs(cwd, savedCfg.vcs_mode);
          let results: Array<[string, string]>;
          let failed = false;
          let syncErrMsg = "";
          try {
            results = syncAll(cwd, savedCfg, ledger);
          } catch (err) {
            if (err instanceof SyncError && err.results) {
              results = err.results;
              failed = true;
              syncErrMsg = err.message;
            } else {
              throw err;
            }
          }
          const warnings = contextWarnings(cwd, savedCfg);
          return { existing, created, vcsMsgs, results, failed, syncErrMsg, warnings };
        });

        const lines = [
          `${outcome.existing ? "Reconfigured" : "Initialized"} sim-harness in ${cwd}`,
          `  config: ${SIM_DIR}/${CONFIG_FILE}`,
          `  ledger: ${SIM_DIR}/${LEDGER_FILE} (${outcome.created ? "created" : "kept existing"})`,
          ...outcome.vcsMsgs.map((m) => `  vcs: ${m}`),
          ...outcome.results.map(([p, s]) => `  sync: ${p} (${s})`),
          ...outcome.warnings.map((w) => `warning: ${w}`),
        ];
        if (outcome.syncErrMsg) {
          lines.push(`error: ${outcome.syncErrMsg}`);
        }
        return { text: lines.join("\n"), isError: outcome.failed };
      }

      case "summary": {
        const root = requireProjectRoot(cwd);
        const budget = asOptionalInt(rawArgs, "budget");
        const focus = asOptionalStringArray(rawArgs, "focus") ?? [];
        const tags = asOptionalStringArray(rawArgs, "tags") ?? [];
        const cfg = loadConfig(root);
        const ledger = loadLedger(root);
        const tools = checkTools(root, cfg);
        const text = renderSummary(ledger, cfg, tools, { focus, tags, budget });
        return { text: text.trimEnd() };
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
        const meta = asOptionalMeta(rawArgs, "meta") ?? {};
        const harness = asOptionalString(rawArgs, "harness") ?? env.SIM_HARNESS ?? "";
        const model = asOptionalString(rawArgs, "model") ?? env.SIM_MODEL ?? "";

        const lines = await withProjectLock(root, () => {
          const cfg = loadConfig(root);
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
            meta,
            harness,
            model,
            metaFields: cfg.meta_fields,
          });
          saveLedger(root, ledger);
          const out: string[] = [];
          const via = res.resolvedFrom ? ` (via alias ${res.resolvedFrom})` : "";
          const reopenedNote = res.reopened ? " (reopened)" : "";
          const revertedNote = res.attempt.reverted ? " (reverted)" : "";
          const verb = res.created ? "Created" : "Updated";
          out.push(
            `${verb} ${res.problem.id}${via}${reopenedNote}: attempt ${res.attempt.attempt} ${res.attempt.verdict}${revertedNote}`,
          );
          for (const w of res.warnings) {
            out.push(`warning: ${w}`);
          }
          out.push(...collectAutoSyncLines(root, cfg, ledger, false, true));
          return out;
        });

        return { text: lines.join("\n") };
      }

      case "show": {
        const root = requireProjectRoot(cwd);
        const pid = asRequiredString(rawArgs, "id");
        const asJson = asOptionalBoolean(rawArgs, "json") ?? false;
        const ledger = loadLedger(root);
        const problem = getProblem(ledger, pid);
        if (asJson) {
          return { text: JSON.stringify(problem, null, 2) };
        }
        const asked = canonicalId(pid);
        const prefix = asked !== problem.id ? `(${asked} is an alias of ${problem.id})\n` : "";
        return { text: (prefix + renderShow(ledger, problem)).trimEnd() };
      }

      case "find": {
        const root = requireProjectRoot(cwd);
        const query = asOptionalString(rawArgs, "query") ?? "";
        const tags = asOptionalStringArray(rawArgs, "tags") ?? [];
        const verdictsList = asOptionalStringArray(rawArgs, "verdicts") ?? [];
        const singleVerdict = asOptionalString(rawArgs, "verdict");
        if (singleVerdict && !verdictsList.includes(singleVerdict)) {
          verdictsList.push(singleVerdict);
        }
        const includeArchived = asOptionalBoolean(rawArgs, "include_archived") ?? false;
        const asJson = asOptionalBoolean(rawArgs, "json") ?? false;

        const ledger = loadLedger(root);
        const results = find(ledger, query, { tags, verdicts: verdictsList, includeArchived });
        if (asJson) {
          return {
            text: JSON.stringify(
              results.map((r) => ({ problem: r.problem, matched_attempts: r.attempts.map((a) => a.attempt) })),
              null,
              2,
            ),
          };
        }
        return { text: renderFind(results).trimEnd() };
      }

      case "archive":
      case "unarchive": {
        const archived = action === "archive";
        const root = requireProjectRoot(cwd);
        const pid = asRequiredString(rawArgs, "id");
        const lines = await withProjectLock(root, () => {
          const cfg = loadConfig(root);
          const ledger = loadLedger(root);
          const { problem, changed } = archived ? archiveProblem(ledger, pid) : unarchiveProblem(ledger, pid);
          const out: string[] = [];
          if (changed) {
            saveLedger(root, ledger);
            out.push(`${problem.id}: ${archived ? "archived" : "unarchived"}`);
          } else {
            out.push(`${problem.id}: already ${archived ? "archived" : "unarchived"} (unchanged)`);
          }
          out.push(...collectAutoSyncLines(root, cfg, ledger, false, changed));
          return out;
        });
        return { text: lines.join("\n") };
      }

      case "merge": {
        const root = requireProjectRoot(cwd);
        const srcArg = asRequiredString(rawArgs, "src");
        const dstArg = asRequiredString(rawArgs, "dst");
        const lines = await withProjectLock(root, () => {
          const cfg = loadConfig(root);
          const ledger = loadLedger(root);
          const srcId = resolveId(ledger, srcArg);
          const dst = merge(ledger, srcArg, dstArg);
          saveLedger(root, ledger);
          return [
            `Merged ${srcId} into ${dst.id} (${dst.attempts.length} attempts); alias ${srcId} -> ${dst.id}`,
            ...collectAutoSyncLines(root, cfg, ledger, false, true),
          ];
        });
        return { text: lines.join("\n") };
      }

      case "import": {
        const root = requireProjectRoot(cwd);
        const hasBatch = rawArgs.batch !== undefined && rawArgs.batch !== null;
        const batchPathArg = asOptionalString(rawArgs, "batch_path");
        if (hasBatch && batchPathArg !== undefined) {
          throw new SimError("pass either 'batch' or 'batch_path', not both");
        }
        if (!hasBatch && batchPathArg === undefined) {
          throw new SimError("import requires either 'batch' (JSON object/array) or 'batch_path'");
        }
        let rawBatch: unknown;
        if (hasBatch) {
          rawBatch = rawArgs.batch;
        } else {
          const resolvedBatch = path.resolve(cwd, batchPathArg!);
          if (!fs.existsSync(resolvedBatch) || !fs.statSync(resolvedBatch).isFile()) {
            throw new SimError(`batch file not found: ${batchPathArg}`);
          }
          try {
            rawBatch = JSON.parse(fs.readFileSync(resolvedBatch, "utf8"));
          } catch (err) {
            throw new SimError(`${batchPathArg} is not valid JSON: ${(err as Error).message}`);
          }
        }

        const dryRun = asOptionalBoolean(rawArgs, "dry_run") ?? false;
        const archiveResolved = asOptionalBoolean(rawArgs, "archive_resolved") ?? false;
        const asJson = asOptionalBoolean(rawArgs, "json") ?? false;

        if (dryRun) {
          const cfg = loadConfig(root);
          const ledger = loadLedger(root);
          const res = importBatch(ledger, rawBatch, { archiveResolved, metaFields: cfg.meta_fields });
          const summaryObj = {
            dry_run: true,
            problems_created: res.problems_created,
            problems_updated: res.problems_updated,
            attempts_added: res.attempts_added,
            attempts_skipped: res.attempts_skipped,
            archived_count: res.archived_count,
            problem_ids: res.problem_ids,
            warnings: res.warnings,
          };
          if (asJson) {
            return { text: JSON.stringify(summaryObj, null, 2) };
          }
          const out = [
            `Dry-run import: ${res.problems_created} created, ${res.problems_updated} updated, ` +
              `${res.attempts_added} attempt(s) added (${res.attempts_skipped} skipped), ` +
              `${res.archived_count} archived (no files modified)`,
            ...res.warnings.map((w) => `warning: ${w}`),
          ];
          return { text: out.join("\n") };
        }

        const text = await withProjectLock(root, () => {
          const cfg = loadConfig(root);
          const ledger = loadLedger(root);
          const res = importBatch(ledger, rawBatch, { archiveResolved, metaFields: cfg.meta_fields });
          const changed = res.problems_created > 0 || res.problems_updated > 0;
          if (changed) {
            saveLedger(root, res.ledger);
          }
          const syncLines = collectAutoSyncLines(root, cfg, res.ledger, asJson, changed);
          const summaryObj = {
            dry_run: false,
            problems_created: res.problems_created,
            problems_updated: res.problems_updated,
            attempts_added: res.attempts_added,
            attempts_skipped: res.attempts_skipped,
            archived_count: res.archived_count,
            problem_ids: res.problem_ids,
            warnings: res.warnings,
          };
          if (asJson) {
            return JSON.stringify(summaryObj, null, 2);
          }
          const out = [
            `Imported: ${res.problems_created} created, ${res.problems_updated} updated, ` +
              `${res.attempts_added} attempt(s) added (${res.attempts_skipped} skipped), ` +
              `${res.archived_count} archived`,
            ...res.warnings.map((w) => `warning: ${w}`),
            ...syncLines,
          ];
          return out.join("\n");
        });
        return { text };
      }

      case "check_tools": {
        const root = requireProjectRoot(cwd);
        const staged = asOptionalBoolean(rawArgs, "staged") ?? false;
        const strict = asOptionalBoolean(rawArgs, "strict") ?? false;
        const asJson = asOptionalBoolean(rawArgs, "json") ?? false;
        const noSync = (asOptionalBoolean(rawArgs, "no_sync") ?? false) || staged;

        let cfg: SimConfig;
        let report: ReturnType<typeof checkTools>;
        let extraLines: string[] = [];

        if (!noSync) {
          const res = await withProjectLock(root, () => {
            const lockedCfg = loadConfig(root);
            const lockedReport = checkTools(root, lockedCfg, { staged });
            const syncLines = collectAutoSyncLines(root, lockedCfg, loadLedger(root), asJson, false);
            return { cfg: lockedCfg, report: lockedReport, syncLines };
          });
          cfg = res.cfg;
          report = res.report;
          extraLines = res.syncLines;
        } else {
          cfg = loadConfig(root);
          report = checkTools(root, cfg, { staged });
        }

        const isError = !report.ok && (strict || cfg.tool_gate_mode === "enforce");
        if (asJson) {
          return { text: JSON.stringify(report.toDict(), null, 2), isError };
        }
        const out = [formatToolReport(report), ...extraLines];
        return { text: out.join("\n"), isError };
      }

      case "install_git_hook": {
        const root = requireProjectRoot(cwd);
        const res = await withProjectLock(root, () => installGitHook(root));
        return {
          text: `pre-commit hook: ${path.relative(root, res.path) || res.path} (${res.status})`,
        };
      }

      case "sync": {
        const root = requireProjectRoot(cwd);
        const outcome = await withProjectLock(root, () => {
          const cfg = loadConfig(root);
          let results: Array<[string, string]>;
          let failed = false;
          let errMsg = "";
          try {
            results = syncAll(root, cfg);
          } catch (err) {
            if (err instanceof SyncError && err.results) {
              results = err.results;
              failed = true;
              errMsg = err.message;
            } else {
              throw err;
            }
          }
          const warnings = contextWarnings(root, cfg);
          return { results, failed, errMsg, warnings };
        });
        const out = [
          ...outcome.results.map(([p, status]) => `${p}: ${status}`),
          ...outcome.warnings.map((w) => `warning: ${w}`),
        ];
        if (outcome.errMsg) {
          out.push(`error: ${outcome.errMsg}`);
        }
        return { text: out.join("\n"), isError: outcome.failed };
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { text: `sim: ${msg}`, isError: true };
  }
}

// --------------------------------------------------------------------------- minimal JSON-RPC 2.0 MCP stdio server

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

function rpcOk(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function rpcErr(id: string | number | null, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export async function handleJsonRpcMessage(msg: unknown): Promise<JsonRpcResponse | null> {
  if (!isPlainObject(msg)) {
    return rpcErr(null, -32600, "Invalid Request");
  }
  const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;
  const id = hasId ? (msg.id as string | number | null) : null;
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
      const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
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
        tools: [SIM_TOOL_DEFINITION],
      });
    }

    case "tools/call": {
      const toolName = params.name;
      if (toolName !== SIM_TOOL_NAME) {
        return rpcErr(id, -32602, `Unknown tool: ${String(toolName)}`);
      }
      const result = await executeSimTool(params.arguments ?? {});
      const payload: { content: Array<{ type: "text"; text: string }>; isError?: boolean } = {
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

export function startStdioServer(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): void {
  let buffer = "";
  let queue: Promise<void> = Promise.resolve();

  const processLine = (rawLine: string): void => {
    const line = rawLine.replace(/\r$/, "").trim();
    if (!line) return;
    queue = queue.then(async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        output.write(JSON.stringify(rpcErr(null, -32700, "Parse error")) + "\n");
        return;
      }
      try {
        const res = await handleJsonRpcMessage(parsed);
        if (res !== null) {
          output.write(JSON.stringify(res) + "\n");
        }
      } catch (err) {
        const fallbackId =
          isPlainObject(parsed) && Object.prototype.hasOwnProperty.call(parsed, "id")
            ? (parsed.id as string | number | null)
            : null;
        output.write(
          JSON.stringify(rpcErr(fallbackId, -32603, err instanceof Error ? err.message : String(err))) + "\n",
        );
      }
    });
  };

  output.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code !== "EPIPE") {
      throw err;
    }
  });

  input.setEncoding("utf8");
  input.on("data", (chunk: string) => {
    buffer += chunk;
    let idx: number;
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

function isDirectMain(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isDirectMain()) {
  startStdioServer();
}
