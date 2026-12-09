import * as path from "node:path";

import { executeInit, type InitPatch } from "../app/init.js";
import { executeArchive, executeConsolidate } from "../app/ledger-ops.js";
import {
  executeProposePrepare,
  executeProposeStatus,
  executeSelect,
  type SelectFalsifiedEntry,
} from "../app/propose.js";
import { executeCheckTools, executeFind, executeSummary } from "../app/query.js";
import {
  executeDismissSkill,
  executePromoteAccept,
  executePromoteContinue,
  executePromoteDismiss,
  executePromoteSkills,
  executeQueue,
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
import { PROPOSE_ACTIONS, type ProposeAction } from "../proposals.js";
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
  env: NodeJS.ProcessEnv;
  cwd: string;
}

export function defaultIO(): CliIO {
  return {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    isTTY: Boolean(process.stdin.isTTY),
    env: process.env,
    cwd: process.cwd(),
  };
}

export function resolveCwd(io: Pick<CliIO, "cwd">, projectArg?: string): string {
  return path.resolve(io.cwd, projectArg ?? ".");
}

function printLine(io: CliIO, line: string): void {
  io.stdout(line + "\n");
}

function printErr(io: CliIO, msg: string): void {
  io.stderr(`sim: ${msg}\n`);
}

function projectRoots(projectArg: string | undefined, cwd: string): SimRoots {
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

function projectRoot(projectArg: string | undefined, cwd: string): string {
  return projectRoots(projectArg, cwd).simRoot;
}

const CLI_PROMOTE_STYLE: PromoteMessageStyle = {
  observedLabel: "--observed",
  verdictLabel: "--verdict",
  rerunPromoteHint: (id: string) => `\`sim promote ${id}\` without --continue`,
};

async function cmdInit(args: string[], globalProject: string | undefined, io: CliIO): Promise<number> {
  const parsed = parseSubArgs(args, {
    booleans: new Set(["interactive", "force", "install-git-hook"]),
    strings: new Set([
      "project-name",
      "tools-dir",
      "skills-dir",
      "tool-gate-mode",
      "summary-budget-chars",
      "vcs-mode",
      "queue-rule",
    ]),
    repeatableStrings: new Set(["sync-target", "tools-ignore"]),
    aliases: { "-i": "--interactive" },
  });
  if (parsed.help) {
    io.stdout(SUB_HELP.init);
    return 0;
  }
  if (parsed.positionals.length > 0) {
    throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
  }

  const root = resolveCwd(io, (parsed.flags.project as string | undefined) ?? globalProject);
  const patch: InitPatch = {};
  if (parsed.flags["project-name"] !== undefined) {
    patch.projectName = parsed.flags["project-name"] as string;
  }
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

  const interactive = Boolean(parsed.flags.interactive);
  const outcome = await executeInit({
    root,
    force: Boolean(parsed.flags.force),
    installGitHook: Boolean(parsed.flags["install-git-hook"]),
    patch,
    createDir: false,
    validateExistingLedger: true,
    defaultProjectNameFallback: "",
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

async function cmdArchive(args: string[], globalProject: string | undefined, io: CliIO): Promise<number> {
  const parsed = parseSubArgs(args, {
    booleans: new Set(["unarchive"]),
  });
  if (parsed.help) {
    io.stdout(SUB_HELP.archive);
    return 0;
  }
  if (parsed.positionals.length !== 1) {
    throw new UsageError("usage: sim archive <P#> [--unarchive]");
  }
  const [pid] = parsed.positionals;
  const archived = !parsed.flags.unarchive;
  const root = projectRoot((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);

  const res = await executeArchive({ simRoot: root, id: pid, archived });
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

async function cmdConsolidate(args: string[], globalProject: string | undefined, io: CliIO): Promise<number> {
  const parsed = parseSubArgs(args, {
    strings: new Set(["name"]),
    multi: new Set(["tags"]),
  });
  if (parsed.help) {
    io.stdout(SUB_HELP.consolidate);
    return 0;
  }
  const sources = splitCsv(parsed.positionals);
  if (sources.length === 0) {
    throw new UsageError('usage: sim consolidate <P#> [P# ...] --name "..." [--tags ...]');
  }
  const name = parsed.flags.name as string | undefined;
  if (name === undefined) {
    throw new UsageError("--name is required");
  }
  const tags = splitCsv((parsed.flags.tags as string[] | undefined) ?? []);
  const root = projectRoot((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);

  const res = await executeConsolidate({ simRoot: root, sources, name, tags });
  printLine(io, res.summaryLine);
  if (res.gitNote) {
    printLine(io, `  git: ${res.gitNote}`);
  }
  return 0;
}

async function cmdSummary(args: string[], globalProject: string | undefined, io: CliIO): Promise<number> {
  const parsed = parseSubArgs(args, {
    booleans: new Set(["include-queue"]),
    strings: new Set(["budget"]),
    repeatableStrings: new Set(["tag"]),
  });
  if (parsed.help) {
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

  const root = projectRoot((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);
  const res = executeSummary({
    simRoot: root,
    tags: splitCsv((parsed.flags.tag as string[] | undefined) ?? []),
    budget,
    includeQueue: Boolean(parsed.flags["include-queue"]),
  });
  io.stdout(res.text);
  return 0;
}

async function cmdFind(args: string[], globalProject: string | undefined, io: CliIO): Promise<number> {
  const parsed = parseSubArgs(args, {
    booleans: new Set(["include-archived", "json"]),
    repeatableStrings: new Set(["id", "tag", "verdict"]),
  });
  if (parsed.help) {
    io.stdout(SUB_HELP.find);
    return 0;
  }
  const root = projectRoot((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);

  const rawIdFlags = parsed.flags.id as string[] | undefined;
  if (rawIdFlags !== undefined) {
    if (
      parsed.positionals.length > 0 ||
      parsed.flags.tag !== undefined ||
      parsed.flags.verdict !== undefined
    ) {
      throw new UsageError("cannot combine --id lookup with query, --tag, or --verdict");
    }
    if (splitCsv(rawIdFlags).length === 0) {
      throw new UsageError("usage: sim find --id <P#|Q#> [--id ...] [--json]");
    }
    const res = executeFind({ simRoot: root, ids: rawIdFlags });
    if (parsed.flags.json) {
      printLine(io, JSON.stringify(res.json, null, 2));
      return 0;
    }
    io.stdout(res.text);
    return 0;
  }

  const res = executeFind({
    simRoot: root,
    query: parsed.positionals.join(" "),
    tags: splitCsv((parsed.flags.tag as string[] | undefined) ?? []),
    verdicts: splitCsv((parsed.flags.verdict as string[] | undefined) ?? []),
    includeArchived: Boolean(parsed.flags["include-archived"]),
  });
  if (parsed.flags.json) {
    printLine(io, JSON.stringify(res.json, null, 2));
  } else {
    io.stdout(res.text);
  }
  return res.matchCount > 0 ? 0 : 1;
}

async function cmdCheckTools(args: string[], globalProject: string | undefined, io: CliIO): Promise<number> {
  const parsed = parseSubArgs(args, {
    booleans: new Set(["json", "strict", "staged"]),
  });
  if (parsed.help) {
    io.stdout(SUB_HELP["check-tools"]);
    return 0;
  }
  if (parsed.positionals.length > 0) {
    throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
  }

  const staged = Boolean(parsed.flags.staged);
  const strict = Boolean(parsed.flags.strict);
  const asJson = Boolean(parsed.flags.json);

  const { simRoot, worktreeRoot } = projectRoots((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);
  const res = executeCheckTools({ simRoot, worktreeRoot, staged, strict });
  printLine(io, asJson ? JSON.stringify(res.json, null, 2) : res.text);
  return res.failed ? 1 : 0;
}

async function cmdQueue(args: string[], globalProject: string | undefined, io: CliIO): Promise<number> {
  const parsed = parseSubArgs(args, {
    booleans: new Set(["reverted", "no-reverted", "reopen", "backfill"]),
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
    io.stdout(SUB_HELP.queue);
    return 0;
  }
  if (parsed.positionals.length > 0) {
    throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
  }

  const pid = parsed.flags.id as string | undefined;
  const name = parsed.flags.name as string | undefined;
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
  const verdict = parsed.flags.verdict as string | undefined;
  if (verdict !== undefined && !isVerdict(verdict)) {
    throw new UsageError(`--verdict must be one of ${VERDICTS.join(", ")}, got ${JSON.stringify(verdict)}`);
  }

  const reverted = parsed.flags.reverted ? true : parsed.flags["no-reverted"] ? false : undefined;
  const { simRoot, worktreeRoot } = projectRoots((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);

  const res = await executeQueue({
    simRoot,
    worktreeRoot,
    pid,
    name,
    what: parsed.flags.what as string,
    predicted: parsed.flags.predicted as string | undefined,
    observed: parsed.flags.observed as string | undefined,
    verdict,
    reopen: Boolean(parsed.flags.reopen),
    reverted,
    files: (parsed.flags.files as string[] | undefined) ?? [],
    evidence: (parsed.flags.evidence as string[] | undefined) ?? [],
    tags: splitCsv((parsed.flags.tags as string[] | undefined) ?? []),
    harness: parsed.flags.harness as string | undefined,
    model: parsed.flags.model as string | undefined,
    timestamp: parsed.flags.timestamp as string | undefined,
    baseCommit: parsed.flags["base-commit"] as string | undefined,
    tipCommit: parsed.flags["tip-commit"] as string | undefined,
    backfill: Boolean(parsed.flags.backfill),
    env: io.env,
  });

  for (const w of res.warnings) {
    printErr(io, `warning: ${w}`);
  }
  printLine(io, res.summaryLine);
  return 0;
}

async function cmdPromote(args: string[], globalProject: string | undefined, io: CliIO): Promise<number> {
  const parsed = parseSubArgs(args, {
    booleans: new Set(["skills", "dismiss", "continue", "json", "strict", "reverted", "no-reverted", "reopen"]),
    strings: new Set([
      "skill",
      "on-pushed",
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
    io.stdout(SUB_HELP.promote);
    return 0;
  }
  if (parsed.positionals.length > 1) {
    throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.slice(1).join(" ")}`);
  }

  const qid = parsed.positionals[0];
  const skillsAll = Boolean(parsed.flags.skills);
  const skill = parsed.flags.skill as string | undefined;
  const dismiss = Boolean(parsed.flags.dismiss);
  const continueOp = Boolean(parsed.flags.continue);
  const onPushedRaw = parsed.flags["on-pushed"] as string | undefined;
  if (onPushedRaw !== undefined && !(ON_PUSHED_MODES as readonly string[]).includes(onPushedRaw)) {
    throw new UsageError(`--on-pushed must be one of ${ON_PUSHED_MODES.join(", ")}`);
  }
  const onPushed = onPushedRaw as OnPushedMode | undefined;

  const hasQueueTarget = qid !== undefined;
  const hasSkillTarget = skillsAll || skill !== undefined;
  if (!hasQueueTarget && !hasSkillTarget) {
    throw new UsageError(
      "usage: sim promote <Q#> [--dismiss] ... | sim promote --skills | sim promote --skill <stem> [--dismiss]",
    );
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

  const { simRoot, worktreeRoot } = projectRoots((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);

  if (hasQueueTarget) {
    if (parsed.flags.reverted && parsed.flags["no-reverted"]) {
      throw new UsageError("pass either --reverted or --no-reverted, not both");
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
    const overrideReverted = parsed.flags.reverted ? true : parsed.flags["no-reverted"] ? false : undefined;
    const explicitOverrides: PendingPromoteOverrides = {
      ...(overridePid !== undefined ? { problem_id: overridePid } : {}),
      ...(overrideName !== undefined ? { name: overrideName } : {}),
      ...(parsed.flags.what !== undefined ? { what: parsed.flags.what as string } : {}),
      ...(parsed.flags.predicted !== undefined ? { predicted: parsed.flags.predicted as string } : {}),
      ...(parsed.flags.observed !== undefined ? { observed: parsed.flags.observed as string } : {}),
      ...(overrideVerdict !== undefined ? { verdict: overrideVerdict } : {}),
      ...(overrideReverted !== undefined ? { reverted: overrideReverted } : {}),
      ...(parsed.flags.reopen ? { reopen: true } : {}),
      ...(parsed.flags.files !== undefined ? { files: parsed.flags.files as string[] } : {}),
      ...(parsed.flags.evidence !== undefined ? { evidence: parsed.flags.evidence as string[] } : {}),
      ...(parsed.flags.tags !== undefined ? { tags: splitCsv(parsed.flags.tags as string[]) } : {}),
      ...(parsed.flags.harness !== undefined ? { harness: parsed.flags.harness as string } : {}),
      ...(parsed.flags.model !== undefined ? { model: parsed.flags.model as string } : {}),
      ...(parsed.flags.timestamp !== undefined ? { timestamp: parsed.flags.timestamp as string } : {}),
    };

    const res = continueOp
      ? await executePromoteContinue({
          simRoot,
          qid,
          dismiss,
          overrides: explicitOverrides,
          env: io.env,
          style: CLI_PROMOTE_STYLE,
        })
      : dismiss
        ? await executePromoteDismiss({ simRoot, qid, onPushed })
        : await executePromoteAccept({
            simRoot,
            qid,
            onPushed,
            overrides: explicitOverrides,
            env: io.env,
            style: CLI_PROMOTE_STYLE,
          });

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
      throw new UsageError("pass --skill <stem> with --dismiss (cannot bulk-dismiss with --skills)");
    }
    const res = await executeDismissSkill({ simRoot, worktreeRoot, skill });
    printLine(io, res.summaryLine);
    return 0;
  }

  const strict = Boolean(parsed.flags.strict);
  const asJson = Boolean(parsed.flags.json);
  const res = await executePromoteSkills({ simRoot, worktreeRoot, skill, strict });
  printLine(io, asJson ? JSON.stringify(res.json, null, 2) : res.text);
  return res.failed ? 1 : 0;
}

async function cmdPropose(args: string[], globalProject: string | undefined, io: CliIO): Promise<number> {
  const parsed = parseSubArgs(args, {
    booleans: new Set(["json"]),
    strings: new Set(["goal", "count", "base-dir", "baseline", "eval-cmd", "setup-cmd", "batch"]),
    aliases: { "--batch-id": "--batch" },
  });
  if (parsed.help) {
    io.stdout(SUB_HELP.propose);
    return 0;
  }
  if (parsed.positionals.length > 1) {
    throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.slice(1).join(" ")}`);
  }

  const actionRaw = parsed.positionals[0] ?? "prepare";
  if (!(PROPOSE_ACTIONS as readonly string[]).includes(actionRaw)) {
    throw new UsageError(`unknown propose action ${JSON.stringify(actionRaw)} (expected ${PROPOSE_ACTIONS.join(" | ")})`);
  }
  const action = actionRaw as ProposeAction;
  const asJson = Boolean(parsed.flags.json);
  const batchId = parsed.flags.batch as string | undefined;
  const goal = parsed.flags.goal as string | undefined;
  const countRaw = parsed.flags.count as string | undefined;
  const baseDir = parsed.flags["base-dir"] as string | undefined;
  const baseline = parsed.flags.baseline as string | undefined;
  const evalCmd = parsed.flags["eval-cmd"] as string | undefined;
  const setupCmd = parsed.flags["setup-cmd"] as string | undefined;

  const { simRoot, worktreeRoot } = projectRoots((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);

  if (action === "prepare") {
    if (batchId !== undefined) {
      throw new UsageError("cannot pass --batch with `sim propose prepare`");
    }
    if (!goal || !goal.trim()) {
      throw new UsageError("--goal is required for `sim propose prepare`");
    }
    const count = countRaw !== undefined ? parseIntStrict(countRaw, "--count") : undefined;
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
    if (asJson) {
      printLine(io, JSON.stringify(res.json, null, 2));
    } else {
      io.stdout(res.text);
    }
    return 0;
  }

  const prepareOnly = [
    goal !== undefined ? "--goal" : null,
    countRaw !== undefined ? "--count" : null,
    baseDir !== undefined ? "--base-dir" : null,
    baseline !== undefined ? "--baseline" : null,
    evalCmd !== undefined ? "--eval-cmd" : null,
    setupCmd !== undefined ? "--setup-cmd" : null,
  ].filter(Boolean);
  if (prepareOnly.length > 0) {
    throw new UsageError(`cannot pass ${prepareOnly.join(", ")} with \`sim propose ${action}\``);
  }

  const res = executeProposeStatus({ simRoot, batchId });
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

async function cmdSelect(args: string[], globalProject: string | undefined, io: CliIO): Promise<number> {
  const parsed = parseSubArgs(args, {
    booleans: new Set(["dismiss-all", "json"]),
    strings: new Set(["batch", "winner", "verdict", "observed"]),
    repeatableStrings: new Set(["falsified"]),
    aliases: { "--batch-id": "--batch" },
  });
  if (parsed.help) {
    io.stdout(SUB_HELP.select);
    return 0;
  }
  if (parsed.positionals.length > 0) {
    throw new UsageError(`unexpected positional argument(s): ${parsed.positionals.join(" ")}`);
  }

  const { simRoot, worktreeRoot } = projectRoots((parsed.flags.project as string | undefined) ?? globalProject, io.cwd);
  const res = await executeSelect({
    simRoot,
    callingDir: worktreeRoot,
    batchId: parsed.flags.batch as string | undefined,
    winner: parsed.flags.winner as string | undefined,
    verdict: parsed.flags.verdict as string | undefined,
    observed: parsed.flags.observed as string | undefined,
    dismissAll: Boolean(parsed.flags["dismiss-all"]),
    falsified: parseCliFalsifiedEntries(parsed.flags.falsified as string[] | undefined),
    env: io.env,
    style: CLI_PROMOTE_STYLE,
  });
  if (parsed.flags.json) {
    printLine(io, JSON.stringify(res.json, null, 2));
  } else {
    io.stdout(res.text);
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

  try {
    switch (command) {
      case "init":
        return await cmdInit(rest, globalProject, io);
      case "queue":
        return await cmdQueue(rest, globalProject, io);
      case "promote":
        return await cmdPromote(rest, globalProject, io);
      case "propose":
        return await cmdPropose(rest, globalProject, io);
      case "select":
        return await cmdSelect(rest, globalProject, io);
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
  } catch (err) {
    if (err instanceof SimError) {
      printErr(io, err.message);
      return 2;
    }
    throw err;
  }
}
