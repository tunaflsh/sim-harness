export { SimError } from "./core/errors.js";
export { atomicWrite, readJson, realpathSafe, safeRelpath, writeJson } from "./core/fs.js";
export { detectGitWorktree, type GitWorktreeInfo } from "./core/git.js";
export { type LockOptions } from "./core/lock.js";

export {
  CONFIG_FILE,
  CONFIG_VERSION,
  configPath,
  DEFAULT_CONFIG,
  DEFAULT_SYNC_TARGETS,
  defaultConfig,
  isInitialized,
  LEDGER_FILE,
  ledgerPath,
  LOCK_FILE,
  lockPath,
  QUEUE_FILE,
  queuePath,
  SIM_DIR,
  simDir,
  TOOL_GATE_MODES,
  VCS_MODES,
  VERSION,
  type SimConfig,
  type ToolGateMode,
  type VcsMode,
} from "./config/constants.js";
export { resolveSimRoots, withProjectLock, type SimRoots } from "./config/roots.js";
export { loadConfig, validateConfig, writeConfig } from "./config/schema.js";

export { continuePromoteGitAction } from "./git/continue.js";
export { applyPromoteGitAction } from "./git/land-drop.js";
export { resolveQueueGitProvenance } from "./git/provenance.js";
export {
  PromoteConflictError,
  type ContinuePromoteGitOptions,
  type ContinuePromoteGitResult,
  type PendingGitOp,
  type PendingPromoteOverrides,
  type PromoteGitActionOptions,
  type PromoteGitActionResult,
  type QueueGitProvenance,
} from "./git/types.js";
