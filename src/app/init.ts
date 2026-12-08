import * as fs from "node:fs";
import * as path from "node:path";

import {
  defaultConfig,
  isInitialized,
  ledgerPath,
  type SimConfig,
  type ToolGateMode,
  type VcsMode,
} from "../config/constants.js";
import { withProjectLock } from "../config/roots.js";
import { loadConfig, validateConfig, writeConfig } from "../config/schema.js";
import { SimError, SyncError } from "../core/errors.js";
import { detectGitWorktree } from "../core/git.js";
import { loadLedger, newLedger, saveLedger } from "../ledger/store.js";
import { contextWarnings } from "../sync/context.js";
import { syncAll } from "../sync/fenced-sync.js";
import { installGitHook } from "../sync/hook.js";
import { configureVcs } from "../sync/vcs.js";
import { checkTools } from "../tool-gate/drafts.js";

export interface InitPatch {
  projectName?: string;
  toolsDir?: string;
  skillsDir?: string;
  toolGateMode?: ToolGateMode;
  toolsIgnore?: string[];
  summaryBudgetChars?: number;
  vcsMode?: VcsMode;
  syncTargets?: string[];
}

export interface ExecuteInitOptions {
  root: string;
  force?: boolean;
  installGitHook?: boolean;
  patch?: InitPatch;
  /** Create `root` directory if missing (MCP) vs require existing directory (CLI). Default: false. */
  createDir?: boolean;
  /** Validate existing `ledger.json` with `loadLedger` before writing config (CLI). Default: false. */
  validateExistingLedger?: boolean;
  /** Fallback project name when `path.basename(root)` is empty (e.g. `"project"` in MCP). Default: `""`. */
  defaultProjectNameFallback?: string;
  /** Command label in linked-worktree error message (e.g. ``"`sim init`"`` or `"'init'"`). Default: `"'init'"`. */
  worktreeLabel?: string;
  /** Pre-validate config before acquiring the lock so invalid values never create `.sim/.lock`. Default: false. */
  preValidate?: boolean;
  /** Optional guard invoked after directory/worktree checks and before `prepareConfig`. */
  beforePrepare?: () => void;
  /** Optional async/sync config transform (e.g. interactive TTY prompts) run before locking. */
  prepareConfig?: (base: SimConfig, existing: boolean) => SimConfig | Promise<SimConfig>;
}

export interface InitResult {
  root: string;
  existing: boolean;
  ledgerCreated: boolean;
  vcsMessages: string[];
  syncResults: Array<[string, string]>;
  syncFailed: boolean;
  syncError?: string;
  hookNote: string | null;
  warnings: string[];
}

export function applyInitPatch(base: SimConfig, patch: InitPatch = {}): SimConfig {
  const cfg: SimConfig = {
    ...base,
    tools_ignore: [...base.tools_ignore],
    sync_targets: [...base.sync_targets],
  };
  if (patch.projectName !== undefined) cfg.project = patch.projectName;
  if (patch.toolsDir !== undefined) cfg.tools_dir = patch.toolsDir;
  if (patch.skillsDir !== undefined) cfg.skills_dir = patch.skillsDir;
  if (patch.toolGateMode !== undefined) cfg.tool_gate_mode = patch.toolGateMode;
  if (patch.toolsIgnore !== undefined) cfg.tools_ignore = [...patch.toolsIgnore];
  if (patch.summaryBudgetChars !== undefined) cfg.summary_budget_chars = patch.summaryBudgetChars;
  if (patch.vcsMode !== undefined) cfg.vcs_mode = patch.vcsMode;
  if (patch.syncTargets !== undefined) cfg.sync_targets = [...patch.syncTargets];
  return cfg;
}

export async function executeInit(options: ExecuteInitOptions): Promise<InitResult> {
  const { root } = options;
  if (options.createDir) {
    fs.mkdirSync(root, { recursive: true });
  } else if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new SimError(`${root} is not a directory`);
  }

  const label = options.worktreeLabel ?? "'init'";
  const wt = detectGitWorktree(root);
  if (wt?.isLinked) {
    throw new SimError(
      `cannot run ${label} inside a linked git worktree (${wt.worktreeTop}); run ${label} in the primary worktree (${wt.primaryTop})`,
    );
  }

  const force = Boolean(options.force);
  const patch = options.patch ?? {};
  const defaultProjectName = path.basename(root) || options.defaultProjectNameFallback || "";

  let prepared: { config: SimConfig; existing: boolean } | null = null;
  if (options.prepareConfig) {
    options.beforePrepare?.();
    const existing = isInitialized(root) && !force;
    const base = existing ? loadConfig(root) : defaultConfig(defaultProjectName);
    const transformed = await options.prepareConfig(applyInitPatch(base, patch), existing);
    prepared = { config: validateConfig(transformed), existing };
  } else if (options.preValidate) {
    const previewExisting = isInitialized(root) && !force;
    const previewBase = previewExisting ? loadConfig(root) : defaultConfig(defaultProjectName);
    validateConfig(applyInitPatch(previewBase, patch));
  }

  return withProjectLock(root, () => {
    const existing = prepared !== null ? prepared.existing : isInitialized(root) && !force;
    const cfg =
      prepared !== null
        ? prepared.config
        : validateConfig(applyInitPatch(existing ? loadConfig(root) : defaultConfig(defaultProjectName), patch));

    const lpath = ledgerPath(root);
    const ledgerCreated = !fs.existsSync(lpath);
    if (!ledgerCreated && options.validateExistingLedger) {
      loadLedger(root);
    }

    const savedCfg = writeConfig(root, cfg);
    if (ledgerCreated) {
      saveLedger(root, newLedger(savedCfg.project));
    }

    const vcsMessages = configureVcs(root, savedCfg.vcs_mode);

    let syncResults: Array<[string, string]>;
    let syncFailed = false;
    let syncError: string | undefined;
    try {
      syncResults = syncAll(root, savedCfg);
    } catch (err) {
      if (err instanceof SyncError && err.results) {
        syncResults = err.results;
        syncFailed = true;
        syncError = err.message;
      } else {
        throw err;
      }
    }

    let hookNote: string | null = null;
    if (options.installGitHook) {
      const hookRes = installGitHook(root);
      hookNote = `pre-commit hook: ${path.relative(root, hookRes.path) || hookRes.path} (${hookRes.status})`;
    }

    const warnings = contextWarnings(root, savedCfg);
    const toolReport = checkTools(root, savedCfg);
    if (toolReport.enabled && !toolReport.ok) {
      warnings.push(toolReport.failureMessage());
    }

    return {
      root,
      existing,
      ledgerCreated,
      vcsMessages,
      syncResults,
      syncFailed,
      ...(syncError !== undefined ? { syncError } : {}),
      hookNote,
      warnings,
    };
  });
}
