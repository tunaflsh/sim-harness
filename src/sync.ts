export { SyncError } from "./core/errors.js";

export {
  applyFenced,
  END,
  extractBlock,
  renderBlock,
  START,
  syncAll,
  syncTarget,
} from "./sync/fenced-sync.js";

export {
  CHARS_PER_TOKEN,
  CONTEXT_TOKEN_LIMIT,
  contextWarnings,
  TRUNCATE_BYTES,
} from "./sync/context.js";

export {
  configureVcs,
  EXCLUDE_COMMENT,
  EXCLUDE_LINE,
  gitExcludePath,
} from "./sync/vcs.js";

export {
  applyPreCommitHook,
  HOOK_END,
  HOOK_START,
  installGitHook,
  renderPreCommitBlock,
  type InstallGitHookResult,
} from "./sync/hook.js";
