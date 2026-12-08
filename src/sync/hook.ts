import * as fs from "node:fs";
import * as path from "node:path";

import { SimError, SyncError } from "../core/errors.js";
import { replaceFencedSpans } from "../core/fenced.js";
import { atomicWrite, findPackageRoot, readOptional, realpathSafe } from "../core/fs.js";
import { runGit } from "../core/git.js";
import { escapeRegex, normalizeSlashes } from "../core/utils.js";

export const HOOK_START = "# SIM:PRE-COMMIT:START";
export const HOOK_END = "# SIM:PRE-COMMIT:END";

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function defaultCliFallbackPath(): string {
  return path.join(findPackageRoot(import.meta.url), "dist", "cli.js");
}

export function renderPreCommitBlock(options: { projectRel?: string; fallbackCliPath?: string } = {}): string {
  const projectFlag = options.projectRel ? ` -C ${shellSingleQuote(options.projectRel)}` : "";
  const args = `${projectFlag} check-tools --staged --strict`;
  const fallback = options.fallbackCliPath ?? defaultCliFallbackPath();
  return [
    HOOK_START,
    "# Managed by sim-harness: verify staged tools have matching SKILL.md docs.",
    'if [ -n "${SIM_CLI_PATH:-}" ] && [ -f "$SIM_CLI_PATH" ]; then',
    `  node "$SIM_CLI_PATH"${args} || exit $?`,
    "elif command -v sim >/dev/null 2>&1; then",
    `  sim${args} || exit $?`,
    `elif [ -f ${shellSingleQuote(fallback)} ]; then`,
    `  node ${shellSingleQuote(fallback)}${args} || exit $?`,
    "fi",
    HOOK_END,
  ].join("\n");
}

const HOOK_START_RE = new RegExp(`^[ \\t]*${escapeRegex(HOOK_START)}[ \\t]*\\r?$`, "gm");
const HOOK_END_RE = new RegExp(`^[ \\t]*${escapeRegex(HOOK_END)}[ \\t]*\\r?$`, "gm");
const POSIX_SHELLS = new Set(["sh", "bash", "dash", "zsh", "ksh", "ash", "mksh"]);

function shebangInterpreter(firstLine: string): string | null {
  if (!firstLine.startsWith("#!")) {
    return null;
  }
  const tokens = firstLine.slice(2).trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return "";
  }
  const firstBase = path.posix.basename(normalizeSlashes(tokens[0]));
  if (firstBase === "env") {
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.startsWith("-") || tok.includes("=")) {
        continue;
      }
      return path.posix.basename(normalizeSlashes(tok));
    }
    return "";
  }
  return firstBase;
}

function findHookSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const startRx = new RegExp(HOOK_START_RE.source, "gm");
  const endRx = new RegExp(HOOK_END_RE.source, "gm");
  let pos = 0;
  while (true) {
    startRx.lastIndex = pos;
    const m = startRx.exec(text);
    if (!m) return spans;
    endRx.lastIndex = m.index + m[0].length;
    const e = endRx.exec(text);
    if (!e) {
      throw new SyncError(`found ${HOOK_START} without a matching ${HOOK_END} in pre-commit hook; fix it manually`);
    }
    const end = e.index + e[0].length;
    spans.push([m.index, end]);
    pos = end;
  }
}

export function applyPreCommitHook(existing: string | null, block: string): string {
  if (existing === null || !existing.trim()) {
    return `#!/bin/sh\n\n${block}\n`;
  }
  const text = existing.replace(/\r\n/g, "\n");
  const firstNl = text.indexOf("\n");
  const firstLine = firstNl === -1 ? text : text.slice(0, firstNl);
  const interp = shebangInterpreter(firstLine);
  if (interp !== null && !POSIX_SHELLS.has(interp)) {
    throw new SimError(
      `existing pre-commit hook uses non-shell interpreter (${firstLine.trim()}); ` +
        "invoke `sim check-tools --staged --strict` from that hook manually instead",
    );
  }

  const spans = findHookSpans(text);
  if (spans.length === 0) {
    if (interp !== null) {
      const rest = firstNl === -1 ? "" : text.slice(firstNl + 1).replace(/^\n+/, "");
      if (!rest.trim()) {
        return `${firstLine}\n\n${block}\n`;
      }
      return `${firstLine}\n\n${block}\n\n${rest.replace(/\n+$/, "")}\n`;
    }
    const body = text.replace(/^\n+/, "").replace(/\n+$/, "");
    return `${block}\n\n${body}\n`;
  }

  return replaceFencedSpans(text, spans, block);
}

export interface InstallGitHookResult {
  path: string;
  status: "created" | "updated" | "unchanged";
}

/**
 * Idempotently install a fenced `sim check-tools --staged --strict` block into
 * the repository's `pre-commit` hook (preserving any existing hook content).
 */
export function installGitHook(root: string, options: { fallbackCliPath?: string } = {}): InstallGitHookResult {
  const hookRes = runGit(root, ["rev-parse", "--git-path", "hooks/pre-commit"], undefined, { timeout: 10_000 });
  if (!hookRes.ok || !hookRes.stdout) {
    throw new SimError("not inside a git repository; cannot install pre-commit hook");
  }
  const hookRelOrAbs = hookRes.stdout;
  const hookPath = path.isAbsolute(hookRelOrAbs) ? hookRelOrAbs : path.normalize(path.join(root, hookRelOrAbs));

  const topRes = runGit(root, ["rev-parse", "--show-toplevel"], undefined, { timeout: 10_000 });
  let projectRel = "";
  if (topRes.ok && topRes.stdout) {
    const rel = path.relative(realpathSafe(topRes.stdout), realpathSafe(root));
    if (rel && rel !== "." && !rel.startsWith("..")) {
      projectRel = normalizeSlashes(rel);
    }
  }

  const block = renderPreCommitBlock({ projectRel, fallbackCliPath: options.fallbackCliPath });
  const current = readOptional(hookPath);
  const next = applyPreCommitHook(current, block);

  let alreadyExecutable = false;
  let existingMode = 0o755;
  if (current !== null) {
    try {
      existingMode = fs.statSync(hookPath).mode & 0o7777;
      alreadyExecutable = Boolean(existingMode & 0o100);
    } catch {
      alreadyExecutable = false;
    }
  }

  if (current === next && alreadyExecutable) {
    return { path: hookPath, status: "unchanged" };
  }

  atomicWrite(hookPath, next);
  fs.chmodSync(hookPath, current === null ? 0o755 : existingMode | 0o111);
  return { path: hookPath, status: current === null ? "created" : "updated" };
}
