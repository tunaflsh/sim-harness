import * as path from "node:path";

import { executeInit, type InitPatch } from "../app/init.js";
import { executeArchive, executeConsolidate } from "../app/ledger-ops.js";
import {
  executeProposePrepare,
  executeProposeStatus,
  executeSelect,
  type SelectFalsifiedEntry,
} from "../app/propose.js";
import {
  executeCheckTools,
  executeFind,
  executeMultiSummary,
  executeSummary,
  recordExtraSummaryUsage,
} from "../app/query.js";
import {
  executeDismissSkill,
  executePromoteAccept,
  executePromoteContinue,
  executePromoteDismiss,
  executePromoteSkills,
  executeQueue,
  executeRecordOneStep,
  type PromoteMessageStyle,
} from "../app/queue-promote.js";
import {
  CONFIG_FILE,
  resolveSimRoots,
  SIM_DIR,
  TOOL_GATE_MODES,
  VCS_MODES,
  VERSION,
  type SimConfig,
  type SimRoots,
} from "../config.js";
import { SimError } from "../core/errors.js";
import { ON_PUSHED_MODES, type OnPushedMode, type PendingPromoteOverrides } from "../git/types.js";
import { LEDGER_FILE } from "../ledger/store.js";
import { isVerdict, VERDICTS } from "../ledger/types.js";
import { assertHarnessVersionCurrent } from "../migrations.js";
import { isQueueId } from "../queue.js";
import { computeUsageStats, renderUsageStats } from "../usage/analytics.js";
import { buildUsageEvent, extractErrorInfo, recordUsageEvent, resetUsageLog } from "../usage/store.js";
import type { UsageEventMeta, UsageToolName } from "../usage/types.js";
import {
  parseIntStrict,
  parsePositiveInt,
  parseSubArgs,
  splitCsv,
  UsageError,
} from "./argv.js";
import { MAIN_HELP, SUB_HELP } from "./help.js";
import { promptInteractiveInit } from "./interactive.js";

export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  isTTY: boolean;
  ask?: (prompt: string) => Promise<string>;
  cwd: string;
}

function defaultIO(): CliIO {
  return {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    isTTY: Boolean(process.stdin.isTTY),
    cwd: process.cwd(),
  };
}

function resolveCwd(io: Pick<CliIO, "cwd">, projectArg?: string): string {
  return path.resolve(io.cwd, projectArg ?? ".");
}

function printLine(io: CliIO, line: string): void {
  io.stdout(line + "\n");
}

function printErr(io: CliIO, msg: string): void {
  io.stderr(`sim: ${msg}\n`);
}

function projectRoots(projectArg: string | undefined, cwd: string): SimRoots {
  const target = projectArg !== undefined ? path.resolve(cwd, projectArg) : cwd;
  const roots = resolveSimRoots(target);
  if (roots === null) {
    throw new SimError(
      projectArg !== undefined
        ? `no .sim/config.json found in ${target} or any parent; run \`sim init\` first`
        : "no .sim/config.json found in this directory or any parent; run `sim init` first",
    );
  }
  assertHarnessVersionCurrent(roots.simRoot);
  return roots;
}

const CLI_PROMOTE_STYLE: PromoteMessageStyle = {
  observedLabel: "--observed",
  verdictLabel: "--verdict",
  rerunPromoteHint: (id: string) => `\`sim record ${id} --promote\` without --continue`,
};

interface CliUsageContext {
  roots?: SimRoots;
  meta: UsageEventMeta;
  ok: boolean;
  errorCode?: string;
  error?: string;
  skip?: boolean;
}

const CLI_TRACKED_TOOLS: Record<string, UsageToolName> = {
  init: "init",
  record: "record",
  propose: "propose",
  select: "select",
  archive: "archive",
  consolidate: "consolidate",
  summary: "summary",
  find: "find",
  "check-tools": "check_tools",
  check_tools: "check_tools",
};

async function cmdInit(
  args: string[],
  globalProject: string | undefined,
  io: CliIO,
  usage: CliUsageContext,
): Promise<number> {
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
    ]),
    multi: new Set(["sync-target", "tools-ignore"]),
    aliases: { "-i": "--interactive", "--sync-targets": "--sync-target" },
  });
  if (parsed.help) {
    usage.skip = true;
    io.stdout(SUB_HELP.init);
    return 0;
  }
  if (parsed.positionals.length > 0) {
    throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
  }

  const root = resolveCwd(io, (parsed.flags.project as string | undefined) ?? globalProject);
  const patch: InitPatch = {};
  if (parsed.flags["tools-dir"] !== undefined) {
    patch.toolsDir = parsed.flags["tools-dir"] as string;
  }
  if (parsed.flags["skills-dir"] !== undefined) {
    patch.skillsDir = parsed.flags["skills-dir"] as string;
  }
  if (parsed.flags["tool-gate-mode"] !== undefined) {
    const mode = parsed.flags["tool-gate-mode"] as string;
    if (!(TOOL_GATE_MODES as readonly string[]).includes(mode)) {
      throw new UsageError(`--tool-gate-mode must be one of ${TOOL_GATE_MODES.join(", ")}`);
    }
    patch.toolGateMode = mode as SimConfig["tool_gate_mode"];
  }
  if (parsed.flags["summary-budget-chars"] !== undefined) {
    patch.summaryBudgetChars = parseIntStrict(
      parsed.flags["summary-budget-chars"] as string,
      "--summary-budget-chars",
    );
  }
  if (parsed.flags["vcs-mode"] !== undefined) {
    const mode = parsed.flags["vcs-mode"] as string;
    if (!(VCS_MODES as readonly string[]).includes(mode)) {
      throw new UsageError(`--vcs-mode must be one of ${VCS_MODES.join(", ")}`);
    }
    patch.vcsMode = mode as SimConfig["vcs_mode"];
  }
  if (parsed.flags["sync-target"] !== undefined) {
    patch.syncTargets = [...(parsed.flags["sync-target"] as string[])];
  }
  if (parsed.flags["tools-ignore"] !== undefined) {
    patch.toolsIgnore = [...(parsed.flags["tools-ignore"] as string[])];
  }
  if (parsed.flags["queue-rule"] !== undefined) {
    patch.queueRule = parsed.flags["queue-rule"] as string;
  }
  if (parsed.flags["tool-rule"] !== undefined) {
    patch.toolRule = parsed.flags["tool-rule"] as string;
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
          prepareConfig: (base: SimConfig) => promptInteractiveInit(io, base),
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
  if (outcome.upgradedFrom) {
    printLine(io, `  upgraded: v${outcome.upgradedFrom} -> v${VERSION}`);
  }
  if (outcome.migrationNotes) {
    printLine(io, "");
    printLine(io, outcome.migrationNotes);
  }
  return outcome.syncFailed ? 2 : 0;
}

async function cmdArchive(
  args: string[],
  globalProject: string | undefined,
  io: CliIO,
  usage: CliUsageContext,
): Promise<number> {
  const parsed = parseSubArgs(args, {
    booleans: new Set(["unarchive", "archived", "no-archived"]),
    strings: new Set(["id"]),
  });
  if (parsed.help) {
    usage.skip = true;
    io.stdout(SUB_HELP.archive);
    return 0;
  }
  const flagId = parsed.flags.id as string | undefined;
  if (flagId !== undefined && parsed.positionals.length > 0) {
    throw new UsageError("cannot combine positional <P#> with --id");
  }
  const pid = flagId ?? (parsed.positionals.length === 1 ? parsed.positionals[0] : undefined);
  if (!pid) {
    throw new UsageError("usage: sim archive (<P#> | --id <P#>) [--unarchive | --archived=false]");
  }
  const wantsUnarchive = Boolean(parsed.flags.unarchive) || Boolean(parsed.flags["no-archived"]);
  if (parsed.flags.archived === true && wantsUnarchive) {
    throw new UsageError("cannot combine --archived with --unarchive or --no-archived");
  }
  const archived = parsed.flags.archived !== undefined ? Boolean(parsed.flags.archived) : !wantsUnarchive;
  const roots = projectRoots((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);
  usage.roots = roots;

  const res = await executeArchive({ simRoot: roots.simRoot, id: pid, archived });
  usage.meta.problem_ids = [res.problem.id];
  usage.meta.outcome = res.state;
  if (res.changed) {
    printLine(io, `${res.problem.id}: ${res.state}`);
    if (res.gitNote) {
      printLine(io, `  git: ${res.gitNote}`);
    }
  } else {
    printLine(io, `${res.problem.id}: already ${res.state} (unchanged)`);
  }
  return 0;
}

async function cmdConsolidate(
  args: string[],
  globalProject: string | undefined,
  io: CliIO,
  usage: CliUsageContext,
): Promise<number> {
  const parsed = parseSubArgs(args, {
    strings: new Set(["name"]),
    multi: new Set(["sources"]),
  });
  if (parsed.help) {
    usage.skip = true;
    io.stdout(SUB_HELP.consolidate);
    return 0;
  }
  const flagSources = parsed.flags.sources as string[] | undefined;
  if (flagSources !== undefined && parsed.positionals.length > 0) {
    throw new UsageError("cannot combine positional <P#> arguments with --sources");
  }
  const sources = splitCsv(flagSources ?? parsed.positionals);
  if (sources.length === 0) {
    throw new UsageError('usage: sim consolidate (<P#> [P# ...] | --sources <P#>...) --name "..."');
  }
  const name = parsed.flags.name as string | undefined;
  if (name === undefined) {
    throw new UsageError("--name is required");
  }
  const roots = projectRoots((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);
  usage.roots = roots;

  const res = await executeConsolidate({ simRoot: roots.simRoot, sources, name });
  usage.meta.problem_ids = [...res.sources, res.created.id];
  usage.meta.outcome = "consolidated";
  printLine(io, res.summaryLine);
  if (res.gitNote) {
    printLine(io, `  git: ${res.gitNote}`);
  }
  return 0;
}

async function cmdSummary(
  args: string[],
  globalProject: string | undefined,
  io: CliIO,
  usage: CliUsageContext,
): Promise<number> {
  const parsed = parseSubArgs(args, {
    booleans: new Set(["include-queue"]),
    strings: new Set(["budget"]),
    multi: new Set(["extra-cwds"]),
    aliases: { "--extra-cwd": "--extra-cwds" },
  });
  if (parsed.help) {
    usage.skip = true;
    io.stdout(SUB_HELP.summary);
    return 0;
  }
  if (parsed.positionals.length > 0) {
    throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
  }

  let budget: number | undefined;
  if (parsed.flags.budget !== undefined) {
    budget = parsePositiveInt(parsed.flags.budget as string, "--budget");
  }

  const roots = projectRoots((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);
  usage.roots = roots;
  const includeQueue = Boolean(parsed.flags["include-queue"]);
  usage.meta.include_queue = includeQueue;

  const rawExtras = (parsed.flags["extra-cwds"] as string[] | undefined) ?? [];
  const allRoots: SimRoots[] = [roots];
  const seenSimRoots = new Set<string>([roots.simRoot]);
  for (const extra of rawExtras) {
    if (!extra.trim()) continue;
    const extraRoots = projectRoots(extra, io.cwd);
    if (!seenSimRoots.has(extraRoots.simRoot)) {
      seenSimRoots.add(extraRoots.simRoot);
      allRoots.push(extraRoots);
    }
  }

  if (allRoots.length === 1) {
    const res = executeSummary({
      simRoot: roots.simRoot,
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

  const multi = executeMultiSummary({
    simRoots: allRoots.map((r) => r.simRoot),
    budget,
    includeQueue,
  });
  const primary = multi.workspaces[0];
  usage.meta.mode = primary.mode;
  usage.meta.chars = primary.chars;
  usage.meta.budget = primary.budget;
  usage.meta.shown_ids = primary.shownIds;
  recordExtraSummaryUsage(allRoots, multi.workspaces, "cli", includeQueue, 0);
  io.stdout(multi.text);
  return 0;
}

async function cmdFind(
  args: string[],
  globalProject: string | undefined,
  io: CliIO,
  usage: CliUsageContext,
): Promise<number> {
  const parsed = parseSubArgs(args, {
    booleans: new Set(["include-archived", "json"]),
    strings: new Set(["query"]),
    repeatableStrings: new Set(["id", "verdict"]),
    aliases: { "--verdicts": "--verdict" },
  });
  if (parsed.help) {
    usage.skip = true;
    io.stdout(SUB_HELP.find);
    return 0;
  }
  const roots = projectRoots((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);
  usage.roots = roots;

  const flagQuery = parsed.flags.query as string | undefined;
  const rawIdFlags = parsed.flags.id as string[] | undefined;
  if (rawIdFlags !== undefined) {
    usage.meta.find_mode = "id";
    usage.meta.lookup_ids = splitCsv(rawIdFlags);
    if (
      parsed.positionals.length > 0 ||
      flagQuery !== undefined ||
      parsed.flags.verdict !== undefined
    ) {
      throw new UsageError("cannot combine --id lookup with query or --verdict");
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

  const queryParts = [flagQuery ?? "", ...parsed.positionals].filter((s) => s.trim().length > 0);
  const query = queryParts.join(" ");
  usage.meta.find_mode = "search";
  if (query.trim()) usage.meta.query = query;

  const res = executeFind({
    simRoot: roots.simRoot,
    query,
    verdicts: splitCsv((parsed.flags.verdict as string[] | undefined) ?? []),
    includeArchived: Boolean(parsed.flags["include-archived"]),
  });
  if (res.mode === "search") {
    usage.meta.matched_ids = res.matchedIds;
    usage.meta.match_count = res.matchCount;
  }
  if (parsed.flags.json) {
    printLine(io, JSON.stringify(res.json, null, 2));
  } else {
    io.stdout(res.text);
  }
  return res.matchCount > 0 ? 0 : 1;
}

async function cmdCheckTools(
  args: string[],
  globalProject: string | undefined,
  io: CliIO,
  usage: CliUsageContext,
): Promise<number> {
  const parsed = parseSubArgs(args, {
    booleans: new Set(["json", "strict", "staged", "promote", "dismiss"]),
    strings: new Set(["skill"]),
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
  const promote = Boolean(parsed.flags.promote);
  const dismiss = Boolean(parsed.flags.dismiss);
  const skill = parsed.flags.skill as string | undefined;
  if (skill !== undefined && !skill.trim()) {
    throw new UsageError("--skill requires a non-empty draft name");
  }
  if (staged && (promote || dismiss || skill !== undefined)) {
    throw new UsageError("cannot combine --staged with --promote, --dismiss, or --skill");
  }
  if (promote && dismiss) {
    throw new UsageError("cannot combine --promote with --dismiss");
  }
  if (dismiss && !skill) {
    throw new UsageError("pass --skill <name> with --dismiss");
  }
  if (skill !== undefined && !promote && !dismiss) {
    throw new UsageError("--skill requires --promote or --dismiss");
  }

  const roots = projectRoots((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);
  usage.roots = roots;
  const { simRoot, worktreeRoot } = roots;

  if (dismiss) {
    const res = await executeDismissSkill({ simRoot, worktreeRoot, skill: skill! });
    usage.meta.outcome = "skill_dismissed";
    printLine(io, asJson ? JSON.stringify({ dismissed: res.path }, null, 2) : res.summaryLine);
    return 0;
  }

  if (promote) {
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

  const res = executeCheckTools({ simRoot, worktreeRoot, staged, strict });
  usage.meta.outcome = res.failed ? "failed" : "ok";
  if (res.failed) {
    usage.ok = false;
    usage.errorCode = "CheckToolsFailed";
    usage.error = res.text;
  }
  printLine(io, asJson ? JSON.stringify(res.json, null, 2) : res.text);
  return res.failed ? 1 : 0;
}

const CLI_NEW_ATTEMPT_ONLY_FLAGS = [
  "what",
  "predicted",
  "files",
  "evidence",
  "commits",
  "timestamp",
  "base-commit",
  "tip-commit",
  "backfill",
] as const;

async function cmdRecord(
  args: string[],
  globalProject: string | undefined,
  io: CliIO,
  usage: CliUsageContext,
): Promise<number> {
  const parsed = parseSubArgs(args, {
    booleans: new Set(["promote", "dismiss", "continue", "reverted", "no-reverted", "backfill"]),
    strings: new Set([
      "id",
      "problem-id",
      "name",
      "what",
      "predicted",
      "observed",
      "verdict",
      "base-commit",
      "tip-commit",
      "timestamp",
      "on-pushed",
    ]),
    multi: new Set(["files", "evidence", "commits"]),
  });
  if (parsed.help) {
    usage.skip = true;
    io.stdout(SUB_HELP.record);
    return 0;
  }
  if (parsed.positionals.length > 1) {
    throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.slice(1).join(" ")}`);
  }

  const pos = parsed.positionals[0];
  const flagId = parsed.flags.id as string | undefined;
  if (pos !== undefined && flagId !== undefined) {
    throw new UsageError("cannot combine positional <Q#> with --id");
  }
  if (pos !== undefined && !isQueueId(pos)) {
    throw new UsageError(`positional target must be a queued Q# ID (got ${JSON.stringify(pos)}); use --id P# for problems`);
  }
  const rawId = pos ?? flagId;

  const promote = Boolean(parsed.flags.promote);
  const dismiss = Boolean(parsed.flags.dismiss);
  const continueOp = Boolean(parsed.flags.continue);
  const onPushedRaw = parsed.flags["on-pushed"] as string | undefined;
  if (onPushedRaw !== undefined && !(ON_PUSHED_MODES as readonly string[]).includes(onPushedRaw)) {
    throw new UsageError(`--on-pushed must be one of ${ON_PUSHED_MODES.join(", ")}`);
  }
  const onPushed = onPushedRaw as OnPushedMode | undefined;

  if (promote && dismiss) {
    throw new UsageError("cannot combine --promote with --dismiss");
  }
  if (continueOp && onPushed !== undefined) {
    throw new UsageError("cannot combine --continue with --on-pushed");
  }
  if (parsed.flags.reverted && parsed.flags["no-reverted"]) {
    throw new UsageError("pass either --reverted or --no-reverted, not both");
  }

  const roots = projectRoots((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);
  usage.roots = roots;
  const { simRoot, worktreeRoot } = roots;

  if (rawId !== undefined && isQueueId(rawId)) {
    for (const key of CLI_NEW_ATTEMPT_ONLY_FLAGS) {
      if (parsed.flags[key] !== undefined && parsed.flags[key] !== false) {
        throw new UsageError(`cannot pass --${key} when targeting queued entry ${rawId}`);
      }
    }
    if (!promote && !dismiss && !continueOp) {
      throw new UsageError(`pass --promote, --dismiss, or --continue when targeting queued entry ${rawId}`);
    }

    const overridePid = parsed.flags["problem-id"] as string | undefined;
    const overrideName = parsed.flags.name as string | undefined;
    if (overridePid !== undefined && overrideName !== undefined) {
      throw new UsageError("pass either --problem-id or --name, not both");
    }
    const overrideVerdict = parsed.flags.verdict as string | undefined;
    if (overrideVerdict !== undefined && !isVerdict(overrideVerdict)) {
      throw new UsageError(`--verdict must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(overrideVerdict)}`);
    }
    const overrideReverted =
      parsed.flags.reverted !== undefined
        ? Boolean(parsed.flags.reverted)
        : parsed.flags["no-reverted"]
          ? false
          : undefined;
    const explicitOverrides: PendingPromoteOverrides = {
      ...(overridePid !== undefined ? { problem_id: overridePid } : {}),
      ...(overrideName !== undefined ? { name: overrideName } : {}),
      ...(parsed.flags.observed !== undefined ? { observed: parsed.flags.observed as string } : {}),
      ...(overrideVerdict !== undefined ? { verdict: overrideVerdict } : {}),
      ...(overrideReverted !== undefined ? { reverted: overrideReverted } : {}),
    };

    const res = continueOp
      ? await executePromoteContinue({
          simRoot,
          callingWorktreeRoot: worktreeRoot,
          qid: rawId,
          dismiss,
          overrides: explicitOverrides,
          style: CLI_PROMOTE_STYLE,
        })
      : dismiss
        ? await executePromoteDismiss({ simRoot, callingWorktreeRoot: worktreeRoot, qid: rawId, onPushed })
        : await executePromoteAccept({
            simRoot,
            callingWorktreeRoot: worktreeRoot,
            qid: rawId,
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

  if (dismiss) {
    throw new UsageError("--dismiss requires a queued <Q#> target");
  }
  if (continueOp) {
    throw new UsageError("--continue requires a queued <Q#> target");
  }
  if (parsed.flags["problem-id"] !== undefined) {
    throw new UsageError("--problem-id is only valid when reviewing <Q#>; use --id P# directly");
  }
  if (!promote && onPushed !== undefined) {
    throw new UsageError("--on-pushed requires --promote or --dismiss");
  }

  const pid = rawId;
  const name = parsed.flags.name as string | undefined;
  if (pid === undefined && name === undefined) {
    throw new UsageError("one of --id or --name is required");
  }
  if (pid !== undefined && name !== undefined) {
    throw new UsageError("pass either --id or --name, not both");
  }
  if (parsed.flags.what === undefined) {
    throw new UsageError("--what is required");
  }
  const verdict = parsed.flags.verdict as string | undefined;
  if (verdict !== undefined && !isVerdict(verdict)) {
    throw new UsageError(`--verdict must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(verdict)}`);
  }

  const reverted =
    parsed.flags.reverted !== undefined
      ? Boolean(parsed.flags.reverted)
      : parsed.flags["no-reverted"]
        ? false
        : undefined;
  const backfill = Boolean(parsed.flags.backfill);
  usage.meta.backfill = backfill;

  const recordOpts = {
    simRoot,
    worktreeRoot,
    pid,
    name,
    what: parsed.flags.what as string,
    predicted: parsed.flags.predicted as string | undefined,
    observed: parsed.flags.observed as string | undefined,
    verdict,
    reverted,
    files: (parsed.flags.files as string[] | undefined) ?? [],
    evidence: (parsed.flags.evidence as string[] | undefined) ?? [],
    commits: splitCsv((parsed.flags.commits as string[] | undefined) ?? []),
    timestamp: parsed.flags.timestamp as string | undefined,
    baseCommit: parsed.flags["base-commit"] as string | undefined,
    tipCommit: parsed.flags["tip-commit"] as string | undefined,
    backfill,
  };

  if (promote) {
    const res = await executeRecordOneStep({
      ...recordOpts,
      onPushed,
      style: CLI_PROMOTE_STYLE,
    });
    if (res.logResult) {
      usage.meta.problem_ids = [res.logResult.problem.id];
    }
    usage.meta.outcome = "recorded";
    for (const w of res.warnings) {
      printErr(io, `warning: ${w}`);
    }
    printLine(io, res.summaryLine);
    for (const n of res.gitNotes) {
      printLine(io, `  git: ${n}`);
    }
    return 0;
  }

  const res = await executeQueue(recordOpts);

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

async function cmdPropose(
  args: string[],
  globalProject: string | undefined,
  io: CliIO,
  usage: CliUsageContext,
): Promise<number> {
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
  const batchId = parsed.flags.batch as string | undefined;

  const roots = projectRoots((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);
  usage.roots = roots;
  const { simRoot, worktreeRoot } = roots;

  if (statusOnly) {
    usage.meta.outcome = "status";
    const res = executeProposeStatus({ simRoot, batchId });
    if (asJson) {
      printLine(io, JSON.stringify(res.json, null, 2));
    } else {
      io.stdout(res.text);
    }
    return 0;
  }

  if (batchId !== undefined) {
    throw new UsageError("--batch is status-only; pass --status or `sim propose status`");
  }
  const goal = parsed.flags.goal as string | undefined;
  if (!goal || !goal.trim()) {
    throw new UsageError("--goal is required unless --status is passed");
  }
  const countRaw = parsed.flags.count as string | undefined;
  const count = countRaw !== undefined ? parseIntStrict(countRaw, "--count") : undefined;
  usage.meta.outcome = "prepare";
  const res = await executeProposePrepare({
    simRoot,
    callingDir: worktreeRoot,
    goal,
    count,
    baseline: parsed.flags.baseline as string | undefined,
    evalCmd: parsed.flags["eval-cmd"] as string | undefined,
    setupCmd: parsed.flags["setup-cmd"] as string | undefined,
  });
  if (asJson) {
    printLine(io, JSON.stringify(res.json, null, 2));
  } else {
    io.stdout(res.text);
  }
  return 0;
}

function parseCliFalsifiedEntries(rawList: string[] | undefined): SelectFalsifiedEntry[] | undefined {
  if (!rawList || rawList.length === 0) return undefined;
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

async function cmdSelect(
  args: string[],
  globalProject: string | undefined,
  io: CliIO,
  usage: CliUsageContext,
): Promise<number> {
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

  const roots = projectRoots((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);
  usage.roots = roots;
  const { simRoot, worktreeRoot } = roots;
  const res = await executeSelect({
    simRoot,
    callingDir: worktreeRoot,
    batchId: parsed.flags.batch as string | undefined,
    winner: parsed.flags.winner as string | undefined,
    verdict: parsed.flags.verdict as string | undefined,
    observed: parsed.flags.observed as string | undefined,
    dismissAll: Boolean(parsed.flags["dismiss-all"]),
    falsified: parseCliFalsifiedEntries(parsed.flags.falsified as string[] | undefined),
    style: CLI_PROMOTE_STYLE,
  });
  const problemIds: string[] = [];
  if (res.promoted?.logResult) problemIds.push(res.promoted.logResult.problem.id);
  for (const f of res.falsified) {
    if (f.logResult) problemIds.push(f.logResult.problem.id);
  }
  if (problemIds.length > 0) usage.meta.problem_ids = problemIds;
  usage.meta.outcome = res.promoted ? "selected" : "dismissed_all";
  if (parsed.flags.json) {
    printLine(io, JSON.stringify(res.json, null, 2));
  } else {
    io.stdout(res.text);
  }
  return 0;
}

async function cmdStats(args: string[], globalProject: string | undefined, io: CliIO): Promise<number> {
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
  const rawDays = parsed.flags.days as string | undefined;

  if (reset && (rawDays !== undefined || includeArchived)) {
    throw new UsageError("cannot combine --reset with --days or --include-archived");
  }

  const days = rawDays !== undefined ? parsePositiveInt(rawDays, "--days") : undefined;
  const { simRoot } = projectRoots((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);

  if (reset) {
    const res = resetUsageLog(simRoot);
    if (asJson) {
      printLine(io, JSON.stringify({ reset: true, removed: res.removed }, null, 2));
    } else {
      printLine(io, res.removed ? "Reset usage log (.sim/usage.jsonl removed)." : "Usage log already empty.");
    }
    return 0;
  }

  const report = computeUsageStats(simRoot, { days, includeArchived });
  if (asJson) {
    printLine(io, JSON.stringify(report, null, 2));
  } else {
    io.stdout(renderUsageStats(report));
  }
  return 0;
}

export async function runCli(argv: string[], ioOverride?: Partial<CliIO>): Promise<number> {
  const io: CliIO = { ...defaultIO(), ...ioOverride };

  // Parse leading global options before the subcommand.
  let globalProject: string | undefined;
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
    if (tok === "-C" || tok === "--project" || tok === "--cwd") {
      if (i + 1 >= argv.length) {
        printErr(io, `${tok} requires a directory`);
        return 2;
      }
      globalProject = argv[i + 1];
      i += 2;
      continue;
    }
    if (tok.startsWith("-C=") || tok.startsWith("--project=") || tok.startsWith("--cwd=")) {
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
  const usage: CliUsageContext = { meta: {}, ok: true };

  try {
    let code: number;
    switch (command) {
      case "init":
        code = await cmdInit(rest, globalProject, io, usage);
        break;
      case "record":
        code = await cmdRecord(rest, globalProject, io, usage);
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
      case "check_tools":
        code = await cmdCheckTools(rest, globalProject, io, usage);
        break;
      case "stats":
        return await cmdStats(rest, globalProject, io);
      default:
        throw new UsageError(`unknown command ${JSON.stringify(command)}; run \`sim --help\``);
    }

    if (trackedTool && !usage.skip && usage.roots) {
      recordUsageEvent(
        usage.roots.simRoot,
        buildUsageEvent({
          tool: trackedTool,
          channel: "cli",
          ok: usage.ok,
          durationMs: Date.now() - startMs,
          linkedWorktree: usage.roots.worktreeRoot !== usage.roots.simRoot,
          errorCode: usage.ok ? undefined : usage.errorCode,
          error: usage.ok ? undefined : usage.error,
          meta: usage.meta,
        }),
      );
    }
    return code;
  } catch (err) {
    if (trackedTool && !usage.skip) {
      let roots = usage.roots;
      if (!roots) {
        try {
          roots = resolveSimRoots(resolveCwd(io, globalProject)) ?? undefined;
        } catch {
          roots = undefined;
        }
      }
      if (roots) {
        const info = extractErrorInfo(err);
        recordUsageEvent(
          roots.simRoot,
          buildUsageEvent({
            tool: trackedTool,
            channel: "cli",
            ok: false,
            durationMs: Date.now() - startMs,
            linkedWorktree: roots.worktreeRoot !== roots.simRoot,
            errorCode: info.error_code,
            error: info.error,
            meta: usage.meta,
          }),
        );
      }
    }
    if (err instanceof SimError) {
      printErr(io, err.message);
      return 2;
    }
    throw err;
  }
}
