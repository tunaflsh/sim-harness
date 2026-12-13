import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { SimError } from "./errors.js";
import { isExistingFile, realpathSafe } from "./fs.js";

export const COMMIT_HASH_RE = /^[0-9a-f]{40,64}$/i;
export const COMMIT_SHA_RE = /^[0-9a-f]{7,64}$/i;

export interface GitRunResult {
  ok: boolean;
  missingGit: boolean;
  stdout: string;
  stderr: string;
}

export interface GitReadOnlyResult {
  ok: boolean;
  missingGit: boolean;
  stdout: string;
}

export interface GitRunOptions {
  timeout?: number;
  input?: string;
  trim?: boolean;
}

export interface GitWorktreeInfo {
  worktreeTop: string;
  primaryTop: string;
  isLinked: boolean;
}

export interface ResolvedDotGit {
  gitDir: string;
  commonDir: string | null;
  hasCommonDir: boolean;
}

export function runGit(
  cwd: string,
  args: string[],
  extraEnv?: Record<string, string>,
  options: GitRunOptions = {},
): GitRunResult {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
    ...(options.input !== undefined ? { input: options.input } : {}),
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...(extraEnv ?? {}) },
  });
  if (res.error) {
    const errCode = (res.error as NodeJS.ErrnoException).code;
    return { ok: false, missingGit: errCode === "ENOENT", stdout: "", stderr: res.error.message };
  }
  const trimOutput = options.trim ?? true;
  const rawOut = res.stdout ?? "";
  const rawErr = res.stderr ?? "";
  return {
    ok: res.status === 0,
    missingGit: false,
    stdout: trimOutput ? rawOut.trim() : rawOut,
    stderr: trimOutput ? rawErr.trim() : rawErr,
  };
}

export function runGitReadOnly(cwd: string, args: string[], options?: GitRunOptions): GitReadOnlyResult {
  const res = runGit(cwd, args, undefined, options);
  return { ok: res.ok, missingGit: res.missingGit, stdout: res.stdout };
}

/**
 * Resolve `.git` (directory or gitfile) in `worktreeDir` to its `gitDir` and `commonDir`.
 * Returns `null` if `.git` is a file without a valid `gitdir:` header.
 */
export function resolveGitDirFromDotGit(worktreeDir: string): ResolvedDotGit | null {
  const dotGit = path.join(worktreeDir, ".git");
  const st = fs.statSync(dotGit);
  if (st.isDirectory()) {
    return { gitDir: dotGit, commonDir: dotGit, hasCommonDir: false };
  }
  if (st.isFile()) {
    const raw = fs.readFileSync(dotGit, "utf8");
    const m = /^gitdir:\s*(.+)\s*$/m.exec(raw);
    if (!m) return null;
    const gitDir = path.resolve(worktreeDir, m[1].trim());
    const commonFile = path.join(gitDir, "commondir");
    if (!isExistingFile(commonFile)) {
      return { gitDir, commonDir: gitDir, hasCommonDir: false };
    }
    const commonRel = fs.readFileSync(commonFile, "utf8").split(/\r?\n/)[0].trim();
    if (!commonRel) {
      return { gitDir, commonDir: null, hasCommonDir: true };
    }
    return {
      gitDir,
      commonDir: path.resolve(gitDir, commonRel),
      hasCommonDir: true,
    };
  }
  return null;
}

/**
 * Pure-fs detection of whether `start` lies inside a Git worktree, and if linked,
 * which primary worktree owns `.git/`. Returns `null` outside Git repos, and treats
 * worktrees attached to a bare repository as non-linked roots.
 */
export function detectGitWorktree(start?: string): GitWorktreeInfo | null {
  let cur = path.resolve(start || process.cwd());
  while (true) {
    try {
      const resolved = resolveGitDirFromDotGit(cur);
      if (resolved) {
        if (resolved.commonDir === null) {
          return null;
        }
        if (
          !resolved.hasCommonDir ||
          realpathSafe(resolved.commonDir) === realpathSafe(resolved.gitDir) ||
          path.basename(resolved.commonDir) !== ".git"
        ) {
          return { worktreeTop: cur, primaryTop: cur, isLinked: false };
        }
        return {
          worktreeTop: cur,
          primaryTop: path.dirname(resolved.commonDir),
          isLinked: true,
        };
      }
      // If `.git` existed as a file without a valid `gitdir:` header, return null immediately.
      if (fs.existsSync(path.join(cur, ".git"))) {
        return null;
      }
    } catch {
      // No .git at this level; keep walking up.
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      return null;
    }
    cur = parent;
  }
}

export function resolveGitDir(worktreeDir: string): string {
  const gitDirRes = runGit(worktreeDir, ["rev-parse", "--git-dir"]);
  return gitDirRes.ok ? path.resolve(worktreeDir, gitDirRes.stdout) : path.join(worktreeDir, ".git");
}

export function verifyGitCommit(gitDir: string, ref: string, fieldName: string): string {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.startsWith("-")) {
    throw new SimError(`invalid ${fieldName} ${JSON.stringify(ref)}: not a valid commit in this repository`);
  }
  const res = runGitReadOnly(gitDir, ["rev-parse", "--verify", "--quiet", `${trimmed}^{commit}`]);
  if (res.missingGit) {
    throw new SimError(`cannot verify '${fieldName}': git is not available`);
  }
  if (!res.ok || !COMMIT_HASH_RE.test(res.stdout)) {
    throw new SimError(`invalid ${fieldName} ${JSON.stringify(ref)}: not a valid commit in this repository`);
  }
  return res.stdout.toLowerCase();
}

export function normalizeCommitShas(values?: Iterable<string> | null, fieldName = "commits"): string[] {
  const out: string[] = [];
  if (!values) return out;
  for (const raw of values) {
    const trimmed = String(raw).trim();
    if (!trimmed || !COMMIT_SHA_RE.test(trimmed)) {
      throw new SimError(`invalid ${fieldName} entry ${JSON.stringify(raw)}: expected a valid hex commit hash`);
    }
    const lower = trimmed.toLowerCase();
    if (!out.includes(lower)) {
      out.push(lower);
    }
  }
  return out;
}

export interface CommitMetadata {
  sha: string;
  shortSha: string;
  date: string;
  subject: string;
  files: string[];
}

export const FIND_COMMIT_FILES_LIMIT = 8;

export function parseGitShowMetadata(stdout: string): CommitMetadata | null {
  const sepIdx = stdout.indexOf("\x1e");
  if (sepIdx === -1) return null;
  const header = stdout.slice(0, sepIdx);
  const fields = header.split("\x1f");
  if (fields.length < 4) return null;
  const fullSha = fields[0].trim().toLowerCase();
  const shortSha = fields[1].trim();
  const date = fields[2].trim();
  const subject = fields.slice(3).join("\x1f").replace(/\s+/g, " ").trim();
  if (!fullSha || !shortSha) return null;

  const body = stdout.slice(sepIdx + 1).replace(/^[\x00\r\n]+/, "");
  const files: string[] = [];
  if (body.length > 0) {
    const tokens = body.split("\x00");
    for (let i = 0; i < tokens.length; i++) {
      const statusRaw = tokens[i].trim();
      if (!statusRaw) continue;
      const code = statusRaw[0];
      if (code === "R" || code === "C") {
        const oldPath = tokens[i + 1];
        const newPath = tokens[i + 2];
        i += 2;
        if (oldPath && newPath) {
          files.push(`${code} ${oldPath} -> ${newPath}`);
        }
      } else {
        const filePath = tokens[i + 1];
        i += 1;
        if (filePath) {
          files.push(`${code} ${filePath}`);
        }
      }
    }
  }

  return { sha: fullSha, shortSha, date, subject, files };
}

export function readCommitMetadata(gitDir: string, shas: Iterable<string>): Map<string, CommitMetadata> {
  const result = new Map<string, CommitMetadata>();
  const wt = detectGitWorktree(gitDir);
  if (!wt) return result;

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of shas) {
    const trimmed = raw.trim();
    if (!trimmed || !COMMIT_SHA_RE.test(trimmed)) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(trimmed);
    }
  }
  if (unique.length === 0) return result;

  for (const sha of unique) {
    const res = runGitReadOnly(
      wt.primaryTop,
      [
        "show",
        "--format=tformat:%H%x1f%h%x1f%cs%x1f%s%x1e",
        "--name-status",
        "-z",
        "-m",
        "--first-parent",
        `${sha}^{commit}`,
        "--",
      ],
      { trim: false, timeout: 3000 },
    );
    if (res.missingGit) {
      return result;
    }
    if (!res.ok || !res.stdout) {
      continue;
    }
    const parsed = parseGitShowMetadata(res.stdout);
    if (parsed) {
      result.set(sha.toLowerCase(), parsed);
      if (parsed.sha !== sha.toLowerCase()) {
        result.set(parsed.sha, parsed);
      }
    }
  }
  return result;
}

export function listConflictedFiles(gitDir: string): string[] {
  const res = runGit(gitDir, ["diff", "--name-only", "--diff-filter=U"]);
  if (!res.ok || !res.stdout) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function commitPatchId(worktreeDir: string, sha: string): string {
  const show = runGit(worktreeDir, ["show", "--format=", "--patch", sha], undefined, { trim: false });
  if (!show.ok || !show.stdout) return "";
  const pid = runGit(worktreeDir, ["patch-id", "--stable"], undefined, { input: show.stdout });
  if (!pid.ok || !pid.stdout) return "";
  return pid.stdout.split(/\s+/)[0] ?? "";
}

export function parsePorcelainZPaths(stdout: string): string[] {
  if (!stdout) return [];
  const tokens = stdout.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const filePath = entry.slice(3);
    paths.push(filePath);
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      // Rename/copy emits a second NUL-terminated original path right after; include it so
      // renames into `.sim/` cannot mask changes to the original tracked path.
      i += 1;
      const origPath = tokens[i];
      if (origPath) {
        paths.push(origPath);
      }
    }
  }
  return paths;
}
