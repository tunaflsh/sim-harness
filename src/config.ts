import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const VERSION = "1.0.0";
export const SIM_DIR = ".sim";
export const CONFIG_FILE = "config.json";
export const LEDGER_FILE = "ledger.json";
export const QUEUE_FILE = "queue.json";
export const LOCK_FILE = ".lock";
export const CONFIG_VERSION = 1;

export const TOOL_GATE_MODES = ["enforce", "warn", "off"] as const;
export const VCS_MODES = ["tracked", "local"] as const;

export type ToolGateMode = (typeof TOOL_GATE_MODES)[number];
export type VcsMode = (typeof VCS_MODES)[number];

export interface SimConfig {
  version: number;
  project: string;
  tools_dir: string;
  skills_dir: string;
  tool_gate_mode: ToolGateMode;
  tools_ignore: string[];
  summary_budget_chars: number;
  vcs_mode: VcsMode;
  sync_targets: string[];
}

export const DEFAULT_SYNC_TARGETS: string[] = ["AGENTS.md"];

export const DEFAULT_CONFIG: SimConfig = {
  version: CONFIG_VERSION,
  project: "",
  tools_dir: "tools",
  skills_dir: ".agents/skills",
  tool_gate_mode: "enforce",
  tools_ignore: [],
  summary_budget_chars: 16000,
  vcs_mode: "tracked",
  sync_targets: DEFAULT_SYNC_TARGETS,
};

export class SimError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SimError";
  }
}

// --------------------------------------------------------------------------- paths

export function simDir(root: string): string {
  return path.join(root, SIM_DIR);
}

export function configPath(root: string): string {
  return path.join(root, SIM_DIR, CONFIG_FILE);
}

export function ledgerPath(root: string): string {
  return path.join(root, SIM_DIR, LEDGER_FILE);
}

export function queuePath(root: string): string {
  return path.join(root, SIM_DIR, QUEUE_FILE);
}

export function lockPath(root: string): string {
  return path.join(root, SIM_DIR, LOCK_FILE);
}

export interface GitWorktreeInfo {
  worktreeTop: string;
  primaryTop: string;
  isLinked: boolean;
}

export interface SimRoots {
  /** Canonical project root owning `.sim/` (resolved to primary worktree when inside a linked worktree). */
  simRoot: string;
  /** Working-tree project root corresponding to the caller's worktree (for tools/skills/git checks). */
  worktreeRoot: string;
}

export function isInitialized(root: string): boolean {
  try {
    return fs.statSync(configPath(root)).isFile();
  } catch {
    return false;
  }
}

/**
 * Pure-fs detection of whether `start` lies inside a Git worktree, and if linked,
 * which primary worktree owns `.git/`. Returns `null` outside Git repos or for bare-only common dirs.
 */
export function detectGitWorktree(start?: string): GitWorktreeInfo | null {
  let cur = path.resolve(start || process.cwd());
  while (true) {
    const dotGit = path.join(cur, ".git");
    try {
      const st = fs.statSync(dotGit);
      if (st.isDirectory()) {
        return { worktreeTop: cur, primaryTop: cur, isLinked: false };
      }
      if (st.isFile()) {
        const raw = fs.readFileSync(dotGit, "utf8");
        const m = /^gitdir:\s*(.+)\s*$/m.exec(raw);
        if (!m) return null;
        const gitDir = path.resolve(cur, m[1].trim());
        const commonFile = path.join(gitDir, "commondir");
        if (!fs.existsSync(commonFile)) {
          // Submodule or non-worktree gitfile: treat as standalone repo root.
          return { worktreeTop: cur, primaryTop: cur, isLinked: false };
        }
        const commonRel = fs.readFileSync(commonFile, "utf8").trim();
        if (!commonRel) return null;
        const commonDir = path.resolve(gitDir, commonRel);
        if (realpathSafe(commonDir) === realpathSafe(gitDir)) {
          return { worktreeTop: cur, primaryTop: cur, isLinked: false };
        }
        // Only redirect to primary worktree when commonDir is a standard `.git` directory (not a bare repo).
        if (path.basename(commonDir) !== ".git") {
          return { worktreeTop: cur, primaryTop: cur, isLinked: false };
        }
        return {
          worktreeTop: cur,
          primaryTop: path.dirname(commonDir),
          isLinked: true,
        };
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

function findLocalProjectRoot(start: string, stopAt?: string): string | null {
  let cur = path.resolve(start);
  const stop = stopAt ? path.resolve(stopAt) : null;
  while (true) {
    if (isInitialized(cur)) {
      return cur;
    }
    if (stop && cur === stop) {
      return null;
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      return null;
    }
    cur = parent;
  }
}

/**
 * Resolve both the canonical `.sim/` root (`simRoot`, always in the primary Git worktree when
 * called from a linked worktree) and the caller's corresponding working-tree root (`worktreeRoot`).
 */
export function resolveSimRoots(start?: string): SimRoots | null {
  const startDir = path.resolve(start || process.cwd());
  const wt = detectGitWorktree(startDir);
  if (wt?.isLinked) {
    const rel = path.relative(wt.worktreeTop, startDir);
    const mappedStart = rel ? path.join(wt.primaryTop, rel) : wt.primaryTop;
    const primarySimRoot = findLocalProjectRoot(mappedStart, wt.primaryTop);
    if (primarySimRoot) {
      const subRel = path.relative(wt.primaryTop, primarySimRoot);
      const worktreeRoot = subRel ? path.join(wt.worktreeTop, subRel) : wt.worktreeTop;
      return { simRoot: primarySimRoot, worktreeRoot };
    }
    return null;
  }
  const local = findLocalProjectRoot(startDir);
  return local ? { simRoot: local, worktreeRoot: local } : null;
}

export function findProjectRoot(start?: string): string | null {
  return resolveSimRoots(start)?.simRoot ?? null;
}

export interface QueueGitProvenance {
  worktree?: string;
  branch?: string;
  base_commit?: string;
  tip_commit?: string;
}

const COMMIT_HASH_RE = /^[0-9a-f]{40,64}$/i;

function runGit(
  cwd: string,
  args: string[],
  extraEnv?: Record<string, string>,
): { ok: boolean; missingGit: boolean; stdout: string; stderr: string } {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...(extraEnv ?? {}) },
  });
  if (res.error) {
    return { ok: false, missingGit: true, stdout: "", stderr: res.error.message };
  }
  return {
    ok: res.status === 0,
    missingGit: false,
    stdout: (res.stdout ?? "").trim(),
    stderr: (res.stderr ?? "").trim(),
  };
}

function runGitReadOnly(cwd: string, args: string[]): { ok: boolean; missingGit: boolean; stdout: string } {
  const res = runGit(cwd, args);
  return { ok: res.ok, missingGit: res.missingGit, stdout: res.stdout };
}

function verifyGitCommit(gitDir: string, ref: string, fieldName: string): string {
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

/**
 * Capture read-only git provenance (`worktree`, `branch`, `base_commit`, `tip_commit`)
 * for a queued attempt from the caller's working directory.
 * - Explicit `baseCommit` / `tipCommit` values are verified against git.
 * - When `baseCommit` is omitted, auto-chains from the closest ancestor pending `Q#` in the
 *   same worktree (falling back to worktree fork point / upstream / default branch / `HEAD~1`).
 * - Verifies `base_commit` is an ancestor of `tip_commit` and rejects merge commits in `base..tip`.
 */
export function resolveQueueGitProvenance(
  callingDir: string,
  explicit: { baseCommit?: string; tipCommit?: string } = {},
  existingPending: Array<{ id: string; worktree?: string; tip_commit?: string }> = [],
): QueueGitProvenance {
  const rawBase = explicit.baseCommit !== undefined && explicit.baseCommit.trim() !== "" ? explicit.baseCommit.trim() : undefined;
  const rawTip = explicit.tipCommit !== undefined && explicit.tipCommit.trim() !== "" ? explicit.tipCommit.trim() : undefined;

  const wt = detectGitWorktree(callingDir);
  if (!wt) {
    if (rawBase !== undefined) {
      throw new SimError("cannot verify 'base_commit' outside a git repository");
    }
    if (rawTip !== undefined) {
      throw new SimError("cannot verify 'tip_commit' outside a git repository");
    }
    return {};
  }

  const headCheck = runGitReadOnly(wt.worktreeTop, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (headCheck.missingGit) {
    if (rawBase !== undefined) {
      throw new SimError("cannot verify 'base_commit': git is not available");
    }
    if (rawTip !== undefined) {
      throw new SimError("cannot verify 'tip_commit': git is not available");
    }
    return {};
  }

  const branchRes = runGitReadOnly(wt.worktreeTop, ["symbolic-ref", "--short", "HEAD"]);
  const branch = branchRes.ok && branchRes.stdout ? branchRes.stdout : undefined;

  const tipCommit =
    rawTip !== undefined
      ? verifyGitCommit(wt.worktreeTop, rawTip, "tip_commit")
      : headCheck.ok && COMMIT_HASH_RE.test(headCheck.stdout)
        ? headCheck.stdout.toLowerCase()
        : undefined;

  let baseCommit: string | undefined;
  if (rawBase !== undefined) {
    baseCommit = verifyGitCommit(wt.worktreeTop, rawBase, "base_commit");
  } else if (tipCommit !== undefined) {
    // 1. Auto-chain from the closest pending Q# in the same worktree whose tip_commit is an ancestor of tipCommit.
    const wtCanon = realpathSafe(wt.worktreeTop);
    let bestChainTip: string | undefined;
    let bestChainDist = Number.POSITIVE_INFINITY;
    for (const prev of existingPending) {
      if (!prev.worktree || !prev.tip_commit) continue;
      if (realpathSafe(prev.worktree) !== wtCanon) continue;
      const prevTip = prev.tip_commit.trim().toLowerCase();
      if (!COMMIT_HASH_RE.test(prevTip)) continue;
      if (!runGitReadOnly(wt.worktreeTop, ["merge-base", "--is-ancestor", prevTip, tipCommit]).ok) continue;
      const distRes = runGitReadOnly(wt.worktreeTop, ["rev-list", "--count", `${prevTip}..${tipCommit}`]);
      if (!distRes.ok) continue;
      const dist = Number(distRes.stdout);
      if (Number.isFinite(dist) && dist <= bestChainDist) {
        bestChainDist = dist;
        bestChainTip = prevTip;
      }
    }
    if (bestChainTip !== undefined) {
      baseCommit = bestChainTip;
    } else if (wt.isLinked) {
      const primaryHead = runGitReadOnly(wt.primaryTop, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
      if (primaryHead.ok && COMMIT_HASH_RE.test(primaryHead.stdout)) {
        const mb = runGitReadOnly(wt.worktreeTop, ["merge-base", primaryHead.stdout, tipCommit]);
        if (mb.ok && COMMIT_HASH_RE.test(mb.stdout)) {
          baseCommit = mb.stdout.toLowerCase();
        }
      }
    } else {
      const mbUpstream = runGitReadOnly(wt.worktreeTop, ["merge-base", "@{upstream}", tipCommit]);
      if (mbUpstream.ok && COMMIT_HASH_RE.test(mbUpstream.stdout) && mbUpstream.stdout.toLowerCase() !== tipCommit) {
        baseCommit = mbUpstream.stdout.toLowerCase();
      } else if (branch && branch !== "main" && branch !== "master") {
        for (const defaultRef of ["main", "master"]) {
          const mbDefault = runGitReadOnly(wt.worktreeTop, ["merge-base", defaultRef, tipCommit]);
          if (mbDefault.ok && COMMIT_HASH_RE.test(mbDefault.stdout)) {
            baseCommit = mbDefault.stdout.toLowerCase();
            break;
          }
        }
      }
      if (baseCommit === undefined) {
        const parent = runGitReadOnly(wt.worktreeTop, ["rev-parse", "--verify", "--quiet", `${tipCommit}~1^{commit}`]);
        if (parent.ok && COMMIT_HASH_RE.test(parent.stdout)) {
          baseCommit = parent.stdout.toLowerCase();
        }
      }
    }
  }

  if (baseCommit !== undefined && tipCommit !== undefined) {
    const anc = runGitReadOnly(wt.worktreeTop, ["merge-base", "--is-ancestor", baseCommit, tipCommit]);
    if (!anc.ok) {
      throw new SimError(
        `base_commit (${baseCommit.slice(0, 7)}) is not an ancestor of tip_commit (${tipCommit.slice(0, 7)})`,
      );
    }
    if (baseCommit !== tipCommit) {
      const mergesRes = runGitReadOnly(wt.worktreeTop, ["rev-list", "--merges", `${baseCommit}..${tipCommit}`]);
      if (mergesRes.ok && mergesRes.stdout) {
        const mergeShas = mergesRes.stdout
          .split(/\r?\n/)
          .filter(Boolean)
          .map((s) => s.slice(0, 7));
        const baseShort = baseCommit.slice(0, 7);
        const tipShort = tipCommit.slice(0, 7);
        throw new SimError(
          `commit range ${baseShort}..${tipShort} contains merge commit(s) (${mergeShas.join(", ")}); \`promote\` requires linear history for cherry-pick/rebase. ` +
            `Linearize before queueing: squash (\`git reset --soft ${baseShort} && git commit\`), rebase onto ${baseShort} (\`git rebase ${baseShort}\`), ` +
            `or cherry-pick the non-merge commits onto a clean branch from ${baseShort}.`,
        );
      }
    }
  }

  return {
    worktree: wt.worktreeTop,
    ...(branch ? { branch } : {}),
    ...(baseCommit ? { base_commit: baseCommit } : {}),
    ...(tipCommit ? { tip_commit: tipCommit } : {}),
  };
}

export interface PendingPromoteOverrides {
  problem_id?: string;
  name?: string;
  what?: string;
  predicted?: string;
  observed?: string;
  verdict?: string;
  reverted?: boolean;
  reopen?: boolean;
  files?: string[];
  evidence?: string[];
  tags?: string[];
  harness?: string;
  model?: string;
  timestamp?: string;
}

export interface PendingGitOp {
  kind: "cherry-pick" | "rebase";
  target_dir: string;
  head_before: string;
  base_commit?: string;
  tip_commit: string;
  dropped_commits?: string[];
  old_after?: string[];
  mode: "land" | "drop";
  dismiss: boolean;
  overrides?: PendingPromoteOverrides;
}

export class PromoteConflictError extends SimError {
  readonly pendingGitOp: PendingGitOp;
  constructor(message: string, pendingGitOp: PendingGitOp) {
    super(message);
    this.name = "PromoteConflictError";
    this.pendingGitOp = pendingGitOp;
  }
}

export interface PromoteGitActionOptions {
  /** Primary project root owning `.sim/`. */
  simRoot: string;
  /** Queue entry ID (`Q#`), used in status and conflict messages. */
  qid: string;
  /** Recorded git provenance on the queued entry. */
  provenance: QueueGitProvenance;
  /** `"land"` merges unmerged commits into primary; `"drop"` removes linked worktree/branch or removes commits via reset/rebase. */
  mode: "land" | "drop";
  /** Other pending queue items (excluding this one) to avoid removing shared worktrees/branches and to remap commits after rebase. */
  otherPending: Array<{
    id: string;
    worktree?: string;
    branch?: string;
    base_commit?: string;
    tip_commit?: string;
  }>;
}

export interface PromoteGitActionResult {
  notes: string[];
  /** Updated `base_commit` / `tip_commit` for remaining pending queue items remapped by a rebase. */
  remappedCommits?: Map<string, { base_commit?: string; tip_commit?: string }>;
}

function listConflictedFiles(gitDir: string): string[] {
  const res = runGit(gitDir, ["diff", "--name-only", "--diff-filter=U"]);
  if (!res.ok || !res.stdout) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function dirtyNonSimFiles(worktreeDir: string, simRelPrefix: string, includeUntracked: boolean): string[] {
  const res = spawnSync(
    "git",
    ["status", "--porcelain=v1", includeUntracked ? "--untracked-files=all" : "--untracked-files=no", "-z"],
    {
      cwd: worktreeDir,
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    },
  );
  if (res.error || res.status !== 0 || !res.stdout) {
    return [];
  }
  const simPrefix = simRelPrefix ? `${simRelPrefix.replace(/\\/g, "/").replace(/\/+$/, "")}/${SIM_DIR}` : SIM_DIR;
  const isSimPath = (p: string): boolean => {
    const norm = p.replace(/\\/g, "/");
    return norm === simPrefix || norm.startsWith(`${simPrefix}/`);
  };
  const tokens = res.stdout.split("\0");
  const dirty: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const filePath = entry.slice(3);
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      // Rename/copy emits a second NUL-terminated original path right after.
      i += 1;
    }
    if (!isSimPath(filePath)) {
      dirty.push(filePath);
    }
  }
  return dirty;
}

function snapshotAndCleanTrackedSim(worktreeDir: string, simRelPrefix: string): Map<string, Buffer | null> {
  const simPrefix = simRelPrefix ? `${simRelPrefix.replace(/\\/g, "/").replace(/\/+$/, "")}/${SIM_DIR}` : SIM_DIR;
  const res = spawnSync("git", ["status", "--porcelain=v1", "--untracked-files=no", "-z", "--", simPrefix], {
    cwd: worktreeDir,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  const saved = new Map<string, Buffer | null>();
  if (res.error || res.status !== 0 || !res.stdout) {
    return saved;
  }
  const tokens = res.stdout.split("\0");
  const trackedPaths: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const filePath = entry.slice(3);
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      i += 1;
    }
    trackedPaths.push(filePath);
  }
  for (const rel of trackedPaths) {
    const abs = path.join(worktreeDir, rel);
    try {
      saved.set(rel, fs.readFileSync(abs));
    } catch {
      saved.set(rel, null);
    }
  }
  if (trackedPaths.length > 0) {
    runGit(worktreeDir, ["checkout", "HEAD", "--", ...trackedPaths]);
  }
  return saved;
}

function restoreTrackedSim(worktreeDir: string, saved: Map<string, Buffer | null>): void {
  for (const [rel, content] of saved) {
    const abs = path.join(worktreeDir, rel);
    if (content === null) {
      try {
        fs.unlinkSync(abs);
      } catch {
        // Already absent.
      }
    } else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
  }
}

function commitPatchId(worktreeDir: string, sha: string): string {
  const show = spawnSync("git", ["show", "--format=", "--patch", sha], {
    cwd: worktreeDir,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (show.error || show.status !== 0 || !show.stdout) return "";
  const pid = spawnSync("git", ["patch-id", "--stable"], {
    cwd: worktreeDir,
    input: show.stdout,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (pid.error || pid.status !== 0 || !pid.stdout) return "";
  return pid.stdout.trim().split(/\s+/)[0] ?? "";
}

function checkNoUnfinishedGitOp(worktreeDir: string, qid: string, label: string): void {
  const gitDirRes = runGit(worktreeDir, ["rev-parse", "--git-dir"]);
  const gitDirAbs = gitDirRes.ok ? path.resolve(worktreeDir, gitDirRes.stdout) : path.join(worktreeDir, ".git");
  const formatConflicts = () => {
    const conflicts = listConflictedFiles(worktreeDir);
    return conflicts.length > 0 ? `\n  conflicted files:\n${conflicts.map((f) => `    - ${f}`).join("\n")}` : "";
  };
  if (fs.existsSync(path.join(gitDirAbs, "MERGE_HEAD"))) {
    throw new SimError(
      `${label} (${worktreeDir}) has an unfinished merge.${formatConflicts()}\nResolve and commit the merge (or run \`git merge --abort\`) before running \`promote\` for ${qid}.`,
    );
  }
  if (fs.existsSync(path.join(gitDirAbs, "CHERRY_PICK_HEAD"))) {
    throw new SimError(
      `${label} (${worktreeDir}) has an unfinished cherry-pick.${formatConflicts()}\nResolve and run \`git cherry-pick --continue\` (or \`git cherry-pick --abort\`) before running \`promote\` for ${qid}.`,
    );
  }
  if (fs.existsSync(path.join(gitDirAbs, "rebase-merge")) || fs.existsSync(path.join(gitDirAbs, "rebase-apply"))) {
    throw new SimError(
      `${label} (${worktreeDir}) has an unfinished rebase.${formatConflicts()}\nResolve and run \`git rebase --continue\` (or \`git rebase --abort\`) before running \`promote\` for ${qid}.`,
    );
  }
  if (fs.existsSync(path.join(gitDirAbs, "REVERT_HEAD"))) {
    throw new SimError(
      `${label} (${worktreeDir}) has an unfinished revert.${formatConflicts()}\nResolve and run \`git revert --continue\` (or \`git revert --abort\`) before running \`promote\` for ${qid}.`,
    );
  }
}

function formatRangeShort(prov: QueueGitProvenance): string {
  if (prov.base_commit && prov.tip_commit) {
    return `${prov.base_commit.slice(0, 7)}..${prov.tip_commit.slice(0, 7)}`;
  }
  if (prov.tip_commit) {
    return prov.tip_commit.slice(0, 7);
  }
  return "";
}

function computeRebaseRemap(params: {
  targetDir: string;
  baseCommit: string;
  droppedCommits: string[];
  oldAfter: string[];
  otherPending: PromoteGitActionOptions["otherPending"];
}): { newCount: number; remappedIds: string[]; remappedCommits: Map<string, { base_commit?: string; tip_commit?: string }> } {
  const { targetDir, baseCommit, droppedCommits, oldAfter, otherPending } = params;
  const remappedCommits = new Map<string, { base_commit?: string; tip_commit?: string }>();
  const commitMap = new Map<string, string>();
  for (const d of droppedCommits) {
    commitMap.set(d.toLowerCase(), baseCommit.toLowerCase());
  }

  const newAfterRes = runGit(targetDir, ["rev-list", "--reverse", `${baseCommit}..HEAD`]);
  const newAfter =
    newAfterRes.ok && newAfterRes.stdout
      ? newAfterRes.stdout
          .split(/\r?\n/)
          .filter(Boolean)
          .map((s) => s.toLowerCase())
      : [];
  if (newAfter.length === oldAfter.length) {
    for (let i = 0; i < oldAfter.length; i++) {
      commitMap.set(oldAfter[i].toLowerCase(), newAfter[i]);
    }
  } else {
    const newPatchIds = newAfter.map((sha) => ({ sha, pid: commitPatchId(targetDir, sha) }));
    let cursor = 0;
    let lastMapped = baseCommit.toLowerCase();
    for (const oldSha of oldAfter) {
      const oldPid = commitPatchId(targetDir, oldSha);
      let matchedIdx = -1;
      if (oldPid) {
        for (let j = cursor; j < newPatchIds.length; j++) {
          if (newPatchIds[j].pid === oldPid) {
            matchedIdx = j;
            break;
          }
        }
      }
      if (matchedIdx !== -1) {
        lastMapped = newPatchIds[matchedIdx].sha;
        commitMap.set(oldSha.toLowerCase(), lastMapped);
        cursor = matchedIdx + 1;
      } else {
        commitMap.set(oldSha.toLowerCase(), lastMapped);
      }
    }
  }

  const targetCanon = realpathSafe(targetDir);
  const remappedIds: string[] = [];
  for (const other of otherPending) {
    if (!other.worktree || realpathSafe(other.worktree) !== targetCanon) continue;
    const nextBase =
      other.base_commit && commitMap.has(other.base_commit.toLowerCase())
        ? commitMap.get(other.base_commit.toLowerCase())!
        : other.base_commit;
    const nextTip =
      other.tip_commit && commitMap.has(other.tip_commit.toLowerCase())
        ? commitMap.get(other.tip_commit.toLowerCase())!
        : other.tip_commit;
    if (nextBase !== other.base_commit || nextTip !== other.tip_commit) {
      remappedCommits.set(other.id, { base_commit: nextBase, tip_commit: nextTip });
      remappedIds.push(other.id);
    }
  }

  return { newCount: newAfter.length, remappedIds, remappedCommits };
}

function cleanupLandedLinkedWorktree(params: {
  primaryTop: string;
  primaryBranch?: string;
  itemWorktree?: string;
  branch?: string;
  verifiedTip?: string;
  rangeLabel: string;
  sharedWtIds: string[];
  sharedBranchIds: string[];
}): string[] {
  const { primaryTop, primaryBranch, itemWorktree, branch, verifiedTip, rangeLabel, sharedWtIds, sharedBranchIds } = params;
  const notes: string[] = [];
  if (itemWorktree) {
    if (sharedWtIds.length > 0) {
      notes.push(`kept worktree ${itemWorktree} (still referenced by ${sharedWtIds.join(", ")})`);
    } else if (fs.existsSync(itemWorktree)) {
      const rmRes = runGit(primaryTop, ["worktree", "remove", "--force", itemWorktree]);
      if (!rmRes.ok) {
        throw new SimError(`failed to remove worktree ${itemWorktree}: ${rmRes.stderr || rmRes.stdout}`);
      }
      notes.push(`removed worktree ${itemWorktree}`);
    }
  }

  if (branch && branch !== primaryBranch) {
    if (sharedBranchIds.length > 0) {
      notes.push(`kept branch ${branch} (still referenced by ${sharedBranchIds.join(", ")})`);
    } else if (runGit(primaryTop, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).ok) {
      const extraRes = verifiedTip
        ? runGit(primaryTop, ["rev-list", "--count", `${verifiedTip}..refs/heads/${branch}`])
        : null;
      if (!extraRes || (extraRes.ok && Number(extraRes.stdout) === 0)) {
        const delRes = runGit(primaryTop, ["branch", "-D", branch]);
        if (delRes.ok) {
          notes.push(`deleted branch ${branch}`);
        } else {
          throw new SimError(`failed to delete branch ${branch}: ${delRes.stderr || delRes.stdout}`);
        }
      } else {
        notes.push(`kept branch ${branch} (has unlanded commits beyond ${rangeLabel || "tip"})`);
      }
    }
  }
  return notes;
}

function dropCommitsFromWorktree(params: {
  targetDir: string;
  simRelPrefix: string;
  qid: string;
  baseCommit: string;
  tipCommit: string;
  rangeLabel: string;
  otherPending: PromoteGitActionOptions["otherPending"];
}): { notes: string[]; remappedCommits: Map<string, { base_commit?: string; tip_commit?: string }> } {
  const { targetDir, simRelPrefix, qid, baseCommit, tipCommit, rangeLabel, otherPending } = params;
  const notes: string[] = [];
  const remappedCommits = new Map<string, { base_commit?: string; tip_commit?: string }>();

  const countRes = runGit(targetDir, ["rev-list", "--count", `${baseCommit}..${tipCommit}`]);
  if (!countRes.ok || Number(countRes.stdout) <= 0) {
    return { notes, remappedCommits };
  }

  // Guard against rewriting commits already pushed to an upstream tracking branch.
  const upstreamRes = runGit(targetDir, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
  if (upstreamRes.ok && upstreamRes.stdout) {
    if (runGit(targetDir, ["merge-base", "--is-ancestor", tipCommit, "@{upstream}"]).ok) {
      throw new SimError(
        `commits for ${qid} (${rangeLabel}) are already pushed to ${upstreamRes.stdout}; refusing to rewrite published history — revert manually or pass git: false / --no-git`,
      );
    }
  }

  const dirty = dirtyNonSimFiles(targetDir, simRelPrefix, false);
  if (dirty.length > 0) {
    const preview = dirty.slice(0, 5).join(", ") + (dirty.length > 5 ? ", …" : "");
    throw new SimError(
      `worktree (${targetDir}) has uncommitted changes (${preview}); commit or stash them before removing ${qid} (or pass git: false / --no-git)`,
    );
  }

  const branchRes = runGit(targetDir, ["symbolic-ref", "--short", "HEAD"]);
  const branchLabel = branchRes.ok && branchRes.stdout ? branchRes.stdout : "HEAD";
  const currentHead = runGit(targetDir, ["rev-parse", "HEAD"]).stdout.toLowerCase();
  const droppedRes = runGit(targetDir, ["rev-list", `${baseCommit}..${tipCommit}`]);
  const droppedCommits =
    droppedRes.ok && droppedRes.stdout
      ? droppedRes.stdout
          .split(/\r?\n/)
          .filter(Boolean)
          .map((s) => s.toLowerCase())
      : [];
  const oldAfterRes = runGit(targetDir, ["rev-list", "--reverse", `${tipCommit}..HEAD`]);
  const oldAfter =
    oldAfterRes.ok && oldAfterRes.stdout
      ? oldAfterRes.stdout
          .split(/\r?\n/)
          .filter(Boolean)
          .map((s) => s.toLowerCase())
      : [];

  if (tipCommit === currentHead || oldAfter.length === 0) {
    const savedSim = snapshotAndCleanTrackedSim(targetDir, simRelPrefix);
    try {
      const resetRes = runGit(targetDir, ["reset", "--hard", baseCommit]);
      if (!resetRes.ok) {
        throw new SimError(
          `git reset failed while removing ${qid}: ${resetRes.stderr || resetRes.stdout || "unknown error"}`,
        );
      }
      notes.push(`removed ${rangeLabel} from ${branchLabel} (reset to ${baseCommit.slice(0, 7)})`);
    } finally {
      restoreTrackedSim(targetDir, savedSim);
    }
    return { notes, remappedCommits };
  }

  const rebaseRes = runGit(targetDir, [
    "-c",
    "commit.gpgsign=false",
    "rebase",
    "--autostash",
    "--onto",
    baseCommit,
    tipCommit,
  ]);
  if (!rebaseRes.ok) {
    const conflicts = listConflictedFiles(targetDir);
    if (conflicts.length > 0) {
      throw new PromoteConflictError(
        `rebase conflict while removing ${qid} (${rangeLabel}) from ${targetDir}:\n` +
          `  conflicted files:\n${conflicts.map((f) => `    - ${f}`).join("\n")}\n` +
          `Resolve the conflicts and run \`git add <files>\`, then call \`promote\` for ${qid} with \`continue: true\` (\`sim promote ${qid} --continue\`) — or abort with \`git rebase --abort\`.`,
        {
          kind: "rebase",
          target_dir: realpathSafe(targetDir),
          head_before: currentHead,
          base_commit: baseCommit,
          tip_commit: tipCommit,
          dropped_commits: droppedCommits,
          old_after: oldAfter,
          mode: "drop",
          dismiss: false,
        },
      );
    }
    throw new SimError(
      `git rebase failed while removing ${qid}: ${rebaseRes.stderr || rebaseRes.stdout || "unknown error"}`,
    );
  }

  const remap = computeRebaseRemap({ targetDir, baseCommit, droppedCommits, oldAfter, otherPending });
  const remapSuffix = remap.remappedIds.length > 0 ? `; remapped ${remap.remappedIds.join(", ")}` : "";
  notes.push(`removed ${rangeLabel} from ${branchLabel} (rebased ${remap.newCount} commit(s)${remapSuffix})`);

  return { notes, remappedCommits: remap.remappedCommits };
}

/**
 * Execute Git state management for `promote` (accepting or dismissing a queued `Q#` entry):
 * - `"land"`: cherry-picks unlanded `base_commit..tip_commit` onto the primary worktree
 *   (`git cherry-pick`), reporting cherry-pick conflicts cleanly (leaving `Q#` queued and the
 *   conflict state intact for the agent), then cleans up unshared linked worktrees and branches.
 * - `"drop"`: removes unshared linked worktrees/branches without landing, or removes commits for real
 *   via `git reset --hard <base>` (if at `HEAD`) / `git rebase --onto <base> <tip>` (remapping later
 *   pending `Q#` entries, and reporting rebase conflicts if any).
 */
export function applyPromoteGitAction(options: PromoteGitActionOptions): PromoteGitActionResult {
  const { simRoot, qid, provenance, mode, otherPending } = options;
  if (!provenance.tip_commit && !provenance.worktree && !provenance.branch) {
    return { notes: [] };
  }

  const wt = detectGitWorktree(simRoot);
  if (!wt) {
    return { notes: [] };
  }
  const primaryTop = realpathSafe(wt.primaryTop);
  const simRelPrefix = path.relative(primaryTop, realpathSafe(simRoot));

  const headRes = runGit(primaryTop, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (headRes.missingGit || !headRes.ok) {
    return { notes: [] };
  }

  checkNoUnfinishedGitOp(primaryTop, qid, "primary worktree");

  const primaryBranchRes = runGit(primaryTop, ["symbolic-ref", "--short", "HEAD"]);
  const primaryBranch = primaryBranchRes.ok && primaryBranchRes.stdout ? primaryBranchRes.stdout : undefined;

  const itemWorktree = provenance.worktree ? realpathSafe(provenance.worktree) : undefined;
  const isLinkedSource = Boolean(itemWorktree && itemWorktree !== primaryTop);
  const sharedWtIds = itemWorktree
    ? otherPending.filter((o) => o.worktree && realpathSafe(o.worktree) === itemWorktree).map((o) => o.id)
    : [];
  const sharedBranchIds = provenance.branch
    ? otherPending.filter((o) => o.branch === provenance.branch).map((o) => o.id)
    : [];
  const rangeLabel = formatRangeShort(provenance);
  const notes: string[] = [];

  if (mode === "land") {
    if (isLinkedSource && itemWorktree && fs.existsSync(itemWorktree)) {
      checkNoUnfinishedGitOp(itemWorktree, qid, "linked worktree");
      const dirtyWt = dirtyNonSimFiles(itemWorktree, simRelPrefix, true);
      if (dirtyWt.length > 0) {
        const preview = dirtyWt.slice(0, 5).join(", ") + (dirtyWt.length > 5 ? ", …" : "");
        throw new SimError(
          `linked worktree (${itemWorktree}) has uncommitted changes (${preview}); commit or discard them before promoting ${qid} (or pass git: false / --no-git)`,
        );
      }
    }

    let verifiedTip: string | undefined;
    if (provenance.tip_commit) {
      const tipCommit = verifyGitCommit(primaryTop, provenance.tip_commit, "tip_commit");
      verifiedTip = tipCommit;
      const alreadyLanded = runGit(primaryTop, ["merge-base", "--is-ancestor", tipCommit, "HEAD"]).ok;
      if (!alreadyLanded) {
        let pickTarget: string | null = tipCommit;
        if (provenance.base_commit) {
          const baseCommit = verifyGitCommit(primaryTop, provenance.base_commit, "base_commit");
          if (baseCommit === tipCommit) {
            pickTarget = null;
          } else {
            const countRes = runGit(primaryTop, ["rev-list", "--count", `${baseCommit}..${tipCommit}`]);
            pickTarget = countRes.ok && Number(countRes.stdout) > 0 ? `${baseCommit}..${tipCommit}` : null;
          }
        }
        if (pickTarget !== null) {
          const dirtyPrimary = dirtyNonSimFiles(primaryTop, simRelPrefix, false);
          if (dirtyPrimary.length > 0) {
            const preview = dirtyPrimary.slice(0, 5).join(", ") + (dirtyPrimary.length > 5 ? ", …" : "");
            throw new SimError(
              `primary worktree (${primaryTop}) has uncommitted changes (${preview}); commit or stash them before landing ${qid} (or pass git: false / --no-git)`,
            );
          }
          const headBefore = runGit(primaryTop, ["rev-parse", "HEAD"]).stdout.toLowerCase();
          const cpRes = runGit(primaryTop, ["-c", "commit.gpgsign=false", "cherry-pick", pickTarget]);
          if (!cpRes.ok) {
            const conflicts = listConflictedFiles(primaryTop);
            if (conflicts.length > 0) {
              throw new PromoteConflictError(
                `cherry-pick conflict while landing ${qid} (${rangeLabel || tipCommit.slice(0, 7)}) into ${primaryTop}:\n` +
                  `  conflicted files:\n${conflicts.map((f) => `    - ${f}`).join("\n")}\n` +
                  `Resolve the conflicts and run \`git add <files>\`, then call \`promote\` for ${qid} with \`continue: true\` (\`sim promote ${qid} --continue\`) — or abort with \`git cherry-pick --abort\`.`,
                {
                  kind: "cherry-pick",
                  target_dir: primaryTop,
                  head_before: headBefore,
                  ...(provenance.base_commit ? { base_commit: verifyGitCommit(primaryTop, provenance.base_commit, "base_commit") } : {}),
                  tip_commit: tipCommit,
                  mode: "land",
                  dismiss: false,
                },
              );
            }
            throw new SimError(
              `git cherry-pick failed while landing ${qid}: ${cpRes.stderr || cpRes.stdout || "unknown error"}`,
            );
          }
          notes.push(`cherry-picked ${rangeLabel || tipCommit.slice(0, 7)} onto ${primaryBranch ?? "HEAD"}`);
        }
      }
    }

    if (isLinkedSource) {
      notes.push(
        ...cleanupLandedLinkedWorktree({
          primaryTop,
          primaryBranch,
          itemWorktree,
          branch: provenance.branch,
          verifiedTip,
          rangeLabel,
          sharedWtIds,
          sharedBranchIds,
        }),
      );
    }

    return { notes };
  }

  // mode === "drop" (dismiss or reverted: true)
  if (isLinkedSource) {
    if (itemWorktree && sharedWtIds.length > 0) {
      // Shared linked worktree: excise this Q#'s commits via reset/rebase and remap remaining Q# entries on the branch!
      let remappedCommits: Map<string, { base_commit?: string; tip_commit?: string }> | undefined;
      if (fs.existsSync(itemWorktree) && provenance.base_commit && provenance.tip_commit) {
        checkNoUnfinishedGitOp(itemWorktree, qid, "linked worktree");
        const tipCommit = verifyGitCommit(itemWorktree, provenance.tip_commit, "tip_commit");
        const baseCommit = verifyGitCommit(itemWorktree, provenance.base_commit, "base_commit");
        if (baseCommit !== tipCommit && runGit(itemWorktree, ["merge-base", "--is-ancestor", tipCommit, "HEAD"]).ok) {
          const dropRes = dropCommitsFromWorktree({
            targetDir: itemWorktree,
            simRelPrefix,
            qid,
            baseCommit,
            tipCommit,
            rangeLabel,
            otherPending,
          });
          notes.push(...dropRes.notes);
          remappedCommits = dropRes.remappedCommits;
        }
      }
      notes.push(`kept worktree ${itemWorktree} (still referenced by ${sharedWtIds.join(", ")})`);
      if (provenance.branch && provenance.branch !== primaryBranch && sharedBranchIds.length > 0) {
        notes.push(`kept branch ${provenance.branch} (still referenced by ${sharedBranchIds.join(", ")})`);
      }
      return { notes, remappedCommits };
    }

    if (itemWorktree && fs.existsSync(itemWorktree)) {
      const rmRes = runGit(primaryTop, ["worktree", "remove", "--force", itemWorktree]);
      if (!rmRes.ok) {
        throw new SimError(`failed to remove worktree ${itemWorktree}: ${rmRes.stderr || rmRes.stdout}`);
      }
      notes.push(`removed worktree ${itemWorktree}`);
    }
    if (provenance.branch && provenance.branch !== primaryBranch) {
      if (sharedBranchIds.length > 0) {
        notes.push(`kept branch ${provenance.branch} (still referenced by ${sharedBranchIds.join(", ")})`);
      } else if (runGit(primaryTop, ["show-ref", "--verify", "--quiet", `refs/heads/${provenance.branch}`]).ok) {
        const delRes = runGit(primaryTop, ["branch", "-D", provenance.branch]);
        if (!delRes.ok) {
          throw new SimError(`failed to delete branch ${provenance.branch}: ${delRes.stderr || delRes.stdout}`);
        }
        notes.push(`deleted branch ${provenance.branch}`);
      }
    }
    return { notes };
  }

  // Primary worktree drop: excise commits via git reset --hard (if at HEAD) or git rebase --onto (rebasing later commits + remapping Q#)
  if (provenance.tip_commit) {
    const tipCommit = verifyGitCommit(primaryTop, provenance.tip_commit, "tip_commit");
    const onPrimaryHead = runGit(primaryTop, ["merge-base", "--is-ancestor", tipCommit, "HEAD"]).ok;
    if (!onPrimaryHead) {
      if (provenance.branch && provenance.branch !== primaryBranch) {
        if (sharedBranchIds.length > 0) {
          notes.push(`kept branch ${provenance.branch} (still referenced by ${sharedBranchIds.join(", ")})`);
        } else if (runGit(primaryTop, ["show-ref", "--verify", "--quiet", `refs/heads/${provenance.branch}`]).ok) {
          const delRes = runGit(primaryTop, ["branch", "-D", provenance.branch]);
          if (!delRes.ok) {
            throw new SimError(`failed to delete branch ${provenance.branch}: ${delRes.stderr || delRes.stdout}`);
          }
          notes.push(`deleted branch ${provenance.branch}`);
        }
      }
      return { notes };
    }

    if (provenance.base_commit && provenance.base_commit !== tipCommit) {
      const baseCommit = verifyGitCommit(primaryTop, provenance.base_commit, "base_commit");
      return dropCommitsFromWorktree({
        targetDir: primaryTop,
        simRelPrefix,
        qid,
        baseCommit,
        tipCommit,
        rangeLabel,
        otherPending,
      });
    }
  }

  return { notes };
}

export interface ContinuePromoteGitOptions {
  simRoot: string;
  qid: string;
  provenance: QueueGitProvenance;
  pendingOp: PendingGitOp;
  otherPending: PromoteGitActionOptions["otherPending"];
}

export interface ContinuePromoteGitResult extends PromoteGitActionResult {
  aborted?: boolean;
}

/**
 * Resume an interrupted cherry-pick or rebase conflict for `promote --continue` (`continue: true`):
 * - If git is still paused on the conflict, runs `git cherry-pick --continue` / `git rebase --continue`
 *   (throwing `PromoteConflictError` again if a subsequent commit in a multi-commit range also conflicts).
 * - If the user aborted (`git cherry-pick --abort` / `git rebase --abort`), returns `{ aborted: true }`
 *   so callers can clear `pending_git_op` and report cleanly.
 * - Once complete, finishes linked worktree/branch cleanup (for cherry-pick) or remaps stacked `Q#`
 *   commits (for rebase).
 */
export function continuePromoteGitAction(options: ContinuePromoteGitOptions): ContinuePromoteGitResult {
  const { simRoot, qid, provenance, pendingOp, otherPending } = options;
  const wt = detectGitWorktree(simRoot);
  if (!wt) {
    throw new SimError(`cannot continue git operation for ${qid} outside a git repository`);
  }
  const primaryTop = realpathSafe(wt.primaryTop);
  const targetDir = realpathSafe(pendingOp.target_dir);
  const gitDirRes = runGit(targetDir, ["rev-parse", "--git-dir"]);
  const gitDirAbs = gitDirRes.ok ? path.resolve(targetDir, gitDirRes.stdout) : path.join(targetDir, ".git");
  const primaryBranchRes = runGit(primaryTop, ["symbolic-ref", "--short", "HEAD"]);
  const primaryBranch = primaryBranchRes.ok && primaryBranchRes.stdout ? primaryBranchRes.stdout : undefined;
  const itemWorktree = provenance.worktree ? realpathSafe(provenance.worktree) : undefined;
  const isLinkedSource = Boolean(itemWorktree && itemWorktree !== primaryTop);
  const sharedWtIds = itemWorktree
    ? otherPending.filter((o) => o.worktree && realpathSafe(o.worktree) === itemWorktree).map((o) => o.id)
    : [];
  const sharedBranchIds = provenance.branch
    ? otherPending.filter((o) => o.branch === provenance.branch).map((o) => o.id)
    : [];
  const rangeLabel = formatRangeShort({
    base_commit: pendingOp.base_commit ?? provenance.base_commit,
    tip_commit: pendingOp.tip_commit,
  });
  const notes: string[] = [];

  if (pendingOp.kind === "cherry-pick") {
    const inProgress = fs.existsSync(path.join(gitDirAbs, "CHERRY_PICK_HEAD"));
    if (inProgress) {
      const unresolved = listConflictedFiles(targetDir);
      if (unresolved.length > 0) {
        throw new SimError(
          `unresolved cherry-pick conflict(s) remain for ${qid}:\n` +
            `  conflicted files:\n${unresolved.map((f) => `    - ${f}`).join("\n")}\n` +
            `Resolve and stage them with \`git add <files>\`, then re-run \`promote\` for ${qid} with \`continue: true\` (\`sim promote ${qid} --continue\`).`,
        );
      }
      const contRes = runGit(targetDir, ["-c", "commit.gpgsign=false", "cherry-pick", "--continue"], {
        GIT_EDITOR: "true",
      });
      if (!contRes.ok) {
        const nextConflicts = listConflictedFiles(targetDir);
        if (nextConflicts.length > 0) {
          throw new PromoteConflictError(
            `cherry-pick conflict while continuing ${qid} (${rangeLabel}) into ${targetDir}:\n` +
              `  conflicted files:\n${nextConflicts.map((f) => `    - ${f}`).join("\n")}\n` +
              `Resolve the conflicts and run \`git add <files>\`, then call \`promote\` for ${qid} with \`continue: true\` (\`sim promote ${qid} --continue\`) — or abort with \`git cherry-pick --abort\`.`,
            pendingOp,
          );
        }
        throw new SimError(
          `git cherry-pick --continue failed for ${qid}: ${contRes.stderr || contRes.stdout || "unknown error"}`,
        );
      }
    } else {
      const curHead = runGit(targetDir, ["rev-parse", "HEAD"]).stdout.toLowerCase();
      if (curHead === pendingOp.head_before.toLowerCase()) {
        return { notes: [], aborted: true };
      }
    }

    notes.push(`cherry-picked ${rangeLabel || pendingOp.tip_commit.slice(0, 7)} onto ${primaryBranch ?? "HEAD"}`);
    if (isLinkedSource) {
      notes.push(
        ...cleanupLandedLinkedWorktree({
          primaryTop,
          primaryBranch,
          itemWorktree,
          branch: provenance.branch,
          verifiedTip: pendingOp.tip_commit,
          rangeLabel,
          sharedWtIds,
          sharedBranchIds,
        }),
      );
    }
    return { notes };
  }

  // pendingOp.kind === "rebase"
  const inProgress =
    fs.existsSync(path.join(gitDirAbs, "rebase-merge")) || fs.existsSync(path.join(gitDirAbs, "rebase-apply"));
  if (inProgress) {
    const unresolved = listConflictedFiles(targetDir);
    if (unresolved.length > 0) {
      throw new SimError(
        `unresolved rebase conflict(s) remain for ${qid}:\n` +
          `  conflicted files:\n${unresolved.map((f) => `    - ${f}`).join("\n")}\n` +
          `Resolve and stage them with \`git add <files>\`, then re-run \`promote\` for ${qid} with \`continue: true\` (\`sim promote ${qid} --continue\`).`,
      );
    }
    const contRes = runGit(targetDir, ["-c", "commit.gpgsign=false", "rebase", "--continue"], {
      GIT_EDITOR: "true",
    });
    if (!contRes.ok) {
      const nextConflicts = listConflictedFiles(targetDir);
      if (nextConflicts.length > 0) {
        throw new PromoteConflictError(
          `rebase conflict while continuing removal of ${qid} (${rangeLabel}) from ${targetDir}:\n` +
            `  conflicted files:\n${nextConflicts.map((f) => `    - ${f}`).join("\n")}\n` +
            `Resolve the conflicts and run \`git add <files>\`, then call \`promote\` for ${qid} with \`continue: true\` (\`sim promote ${qid} --continue\`) — or abort with \`git rebase --abort\`.`,
          pendingOp,
        );
      }
      throw new SimError(
        `git rebase --continue failed for ${qid}: ${contRes.stderr || contRes.stdout || "unknown error"}`,
      );
    }
  } else {
    // If tip_commit is still an ancestor of HEAD, the rebase was aborted!
    if (runGit(targetDir, ["merge-base", "--is-ancestor", pendingOp.tip_commit, "HEAD"]).ok) {
      return { notes: [], aborted: true };
    }
  }

  const branchRes = runGit(targetDir, ["symbolic-ref", "--short", "HEAD"]);
  const branchLabel = branchRes.ok && branchRes.stdout ? branchRes.stdout : "HEAD";
  const baseCommit = pendingOp.base_commit ?? provenance.base_commit;
  let remappedCommits: Map<string, { base_commit?: string; tip_commit?: string }> | undefined;
  if (baseCommit) {
    const remap = computeRebaseRemap({
      targetDir,
      baseCommit,
      droppedCommits: pendingOp.dropped_commits ?? [],
      oldAfter: pendingOp.old_after ?? [],
      otherPending,
    });
    remappedCommits = remap.remappedCommits;
    const remapSuffix = remap.remappedIds.length > 0 ? `; remapped ${remap.remappedIds.join(", ")}` : "";
    notes.push(`removed ${rangeLabel} from ${branchLabel} (rebased ${remap.newCount} commit(s)${remapSuffix})`);
  } else {
    notes.push(`removed ${rangeLabel} from ${branchLabel}`);
  }
  if (isLinkedSource && itemWorktree && sharedWtIds.length > 0) {
    notes.push(`kept worktree ${itemWorktree} (still referenced by ${sharedWtIds.join(", ")})`);
  }
  return { notes, remappedCommits };
}

/**
 * Resolve symlinks for the deepest existing ancestor of `targetPath` and join
 * the remaining segments, even when the target file does not exist yet.
 */
export function realpathSafe(targetPath: string): string {
  let cur = path.resolve(targetPath);
  const tail: string[] = [];
  while (true) {
    try {
      const resolved = fs.realpathSync(cur);
      return tail.length ? path.join(resolved, ...tail.reverse()) : resolved;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        // E.g. ELOOP or permission error; fall back to resolved lexical path.
        return tail.length ? path.join(cur, ...tail.reverse()) : cur;
      }
      const parent = path.dirname(cur);
      if (parent === cur) {
        return tail.length ? path.join(cur, ...tail.reverse()) : cur;
      }
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

export function safeRelpath(root: string, rel: string, what = "path"): string {
  if (typeof rel !== "string" || !rel.trim()) {
    throw new SimError(`${what} must be a non-empty relative path`);
  }
  const trimmed = rel.trim();
  if (path.isAbsolute(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[A-Za-z]:/.test(trimmed)) {
    throw new SimError(`${what} must be relative to the project root, got ${JSON.stringify(rel)}`);
  }
  const rootAbs = realpathSafe(root);
  const full = realpathSafe(path.join(rootAbs, trimmed));
  if (full !== rootAbs && !full.startsWith(rootAbs + path.sep)) {
    throw new SimError(`${what} escapes the project root: ${JSON.stringify(rel)}`);
  }
  return path.join(root, path.normalize(trimmed));
}

// --------------------------------------------------------------------------- io

function resolveWriteTarget(filePath: string): string {
  // Write through symlinks (e.g. CLAUDE.md -> AGENTS.md stays a symlink and
  // updates the target file instead of replacing the link).
  try {
    const lst = fs.lstatSync(filePath);
    if (lst.isSymbolicLink()) {
      const target = fs.readlinkSync(filePath);
      const resolved = path.isAbsolute(target) ? target : path.resolve(path.dirname(filePath), target);
      return realpathSafe(resolved);
    }
  } catch {
    // Does not exist yet; resolve parent symlinks.
  }
  return realpathSafe(filePath);
}

export function atomicWrite(filePath: string, text: string): void {
  const target = resolveWriteTarget(filePath);
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });

  let mode: number | null = null;
  try {
    mode = fs.statSync(target).mode & 0o7777;
  } catch {
    mode = null;
  }

  const tmp = path.join(parent, `.sim-tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, mode ?? 0o666);
    fs.writeFileSync(fd, text, { encoding: "utf8" });
    fs.closeSync(fd);
    fd = null;
    if (mode !== null) {
      fs.chmodSync(tmp, mode);
    }
    fs.renameSync(tmp, target);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw err;
  }
}

export function readJson(filePath: string): unknown {
  const raw = fs.readFileSync(filePath, "utf8");
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new SimError(`${filePath} is not valid JSON: ${(err as Error).message}`);
  }
}

export function writeJson(filePath: string, data: unknown): void {
  atomicWrite(filePath, JSON.stringify(data, null, 2) + "\n");
}

// --------------------------------------------------------------------------- locking

export interface LockOptions {
  timeoutMs?: number;
  staleMs?: number;
  retryMinMs?: number;
  retryMaxMs?: number;
}

interface LockPayload {
  pid: number;
  hostname: string;
  createdAt: number;
  token: string;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // EPERM means the process exists, owned by another user.
    return code === "EPERM";
  }
}

function parseLockPayload(filePath: string): LockPayload | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    if (!raw.trim()) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<LockPayload>;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof parsed.pid === "number" &&
      typeof parsed.hostname === "string" &&
      typeof parsed.createdAt === "number" &&
      typeof parsed.token === "string"
    ) {
      return parsed as LockPayload;
    }
    return null;
  } catch {
    return null;
  }
}

function isLockStale(st: fs.Stats, payload: LockPayload | null, staleMs: number): boolean {
  const now = Date.now();
  const mtimeAge = Math.max(0, now - st.mtimeMs);
  if (mtimeAge >= staleMs) {
    return true;
  }
  if (payload) {
    const createdAge = Math.max(0, now - payload.createdAt);
    if (createdAge >= staleMs) {
      return true;
    }
    if (payload.hostname === os.hostname() && payload.pid !== process.pid && !isPidAlive(payload.pid)) {
      return true;
    }
  }
  return false;
}

function tryRecoverStaleLock(lp: string, expectedIno: number, expectedToken: string | undefined, staleMs: number): void {
  const recoverPath = `${lp}.recover`;
  // Clean up an abandoned recovery guard if older than 5s.
  try {
    const rst = fs.statSync(recoverPath);
    if (Date.now() - rst.mtimeMs > 5000) {
      fs.unlinkSync(recoverPath);
    }
  } catch {
    // ignore
  }

  let rfd: number;
  try {
    rfd = fs.openSync(recoverPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o644);
    fs.closeSync(rfd);
  } catch {
    return;
  }

  try {
    let curStat: fs.Stats;
    try {
      curStat = fs.statSync(lp);
    } catch {
      return;
    }
    if (expectedIno !== 0 && curStat.ino !== expectedIno) {
      return;
    }
    const curPayload = parseLockPayload(lp);
    if (expectedToken !== undefined && curPayload?.token !== expectedToken) {
      return;
    }
    if (isLockStale(curStat, curPayload, staleMs)) {
      try {
        fs.unlinkSync(lp);
      } catch {
        // already removed
      }
    }
  } finally {
    try {
      fs.unlinkSync(recoverPath);
    } catch {
      // ignore
    }
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function envPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/**
 * Exclusive advisory lockfile (`.sim/.lock`) guarding read-modify-write cycles
 * of `.sim/ledger.json`, `.sim/config.json`, and synced instruction files.
 * Includes jittered retry, timeout, and race-safe stale-lock recovery.
 */
export async function withProjectLock<T>(
  root: string,
  fn: () => T | Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? envPositiveInt("SIM_LOCK_TIMEOUT_MS", 15_000);
  const staleMs = options.staleMs ?? envPositiveInt("SIM_LOCK_STALE_MS", 30_000);
  const retryMinMs = options.retryMinMs ?? 15;
  const retryMaxMs = options.retryMaxMs ?? 50;

  fs.mkdirSync(simDir(root), { recursive: true });
  const lp = lockPath(root);
  const token = crypto.randomBytes(12).toString("hex");
  const payload: LockPayload = {
    pid: process.pid,
    hostname: os.hostname(),
    createdAt: Date.now(),
    token,
  };
  const payloadText = JSON.stringify(payload) + "\n";
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      const fd = fs.openSync(lp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o644);
      let wrote = false;
      try {
        fs.writeFileSync(fd, payloadText, "utf8");
        wrote = true;
      } finally {
        fs.closeSync(fd);
        if (!wrote) {
          try {
            fs.unlinkSync(lp);
          } catch {
            // ignore
          }
        }
      }
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        throw err;
      }

      let st: fs.Stats | null = null;
      try {
        st = fs.statSync(lp);
      } catch {
        continue;
      }
      const existing = parseLockPayload(lp);
      if (isLockStale(st, existing, staleMs)) {
        tryRecoverStaleLock(lp, st.ino, existing?.token, staleMs);
        continue;
      }

      if (Date.now() >= deadline) {
        const owner = existing ? ` (held by pid ${existing.pid} on ${existing.hostname})` : "";
        throw new SimError(
          `timed out waiting for lock ${SIM_DIR}/${LOCK_FILE} after ${timeoutMs}ms${owner}; ` +
            `if no other sim process is running, remove ${SIM_DIR}/${LOCK_FILE}`,
        );
      }

      const delay = retryMinMs + Math.floor(Math.random() * Math.max(1, retryMaxMs - retryMinMs + 1));
      await sleepMs(delay);
    }
  }

  try {
    return await fn();
  } finally {
    const current = parseLockPayload(lp);
    // Only unlink if we can positively confirm this lockfile still belongs to us.
    // Never unlink when `current === null`, as another holder may have just created
    // a fresh 0-byte lockfile after stale recovery and not yet written its payload.
    if (current && current.token === token) {
      try {
        fs.unlinkSync(lp);
      } catch {
        // ignore if already removed
      }
    }
  }
}

// --------------------------------------------------------------------------- config

export function defaultConfig(project = ""): SimConfig {
  return {
    ...DEFAULT_CONFIG,
    project,
    tools_ignore: [...DEFAULT_CONFIG.tools_ignore],
    sync_targets: [...DEFAULT_CONFIG.sync_targets],
  };
}

function normDir(value: unknown, key: string): string {
  if (typeof value !== "string") {
    throw new SimError(`config.${key} must be a string`);
  }
  let v = value.trim().replace(/\\/g, "/");
  if (v === "") {
    return "";
  }
  if (path.isAbsolute(v) || v.startsWith("/") || /^[A-Za-z]:/.test(v) || v.split("/").includes("..")) {
    throw new SimError(`config.${key} must be a path relative to the project root`);
  }
  v = path.posix.normalize(v).replace(/\/+$/, "");
  if (v === "." || v === "") {
    throw new SimError(`config.${key} must be a subdirectory, not the project root itself`);
  }
  return v;
}

function isStrictInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

export function validateConfig(cfg: unknown): SimConfig {
  if (typeof cfg !== "object" || cfg === null || Array.isArray(cfg)) {
    throw new SimError("config.json must contain a JSON object");
  }
  const raw = { ...defaultConfig(), ...(cfg as Record<string, unknown>) };

  const version = raw.version;
  if (!isStrictInt(version) || version < 1 || version > CONFIG_VERSION) {
    throw new SimError(`config.version ${JSON.stringify(version)} is unsupported (expected 1..${CONFIG_VERSION})`);
  }

  if (typeof raw.project !== "string") {
    throw new SimError("config.project must be a string");
  }

  const toolsDir = normDir(raw.tools_dir, "tools_dir");
  const skillsDir = normDir(raw.skills_dir, "skills_dir");
  if (!skillsDir) {
    throw new SimError("config.skills_dir must not be empty");
  }

  if (typeof raw.tool_gate_mode !== "string" || !(TOOL_GATE_MODES as readonly string[]).includes(raw.tool_gate_mode)) {
    throw new SimError(`config.tool_gate_mode must be one of ${TOOL_GATE_MODES.join(", ")}`);
  }

  const ignore = raw.tools_ignore;
  if (!Array.isArray(ignore) || !ignore.every((p) => typeof p === "string")) {
    throw new SimError("config.tools_ignore must be a list of glob strings");
  }

  const budget = raw.summary_budget_chars;
  if (!isStrictInt(budget) || budget <= 0) {
    throw new SimError("config.summary_budget_chars must be a positive integer");
  }

  if (typeof raw.vcs_mode !== "string" || !(VCS_MODES as readonly string[]).includes(raw.vcs_mode)) {
    throw new SimError(`config.vcs_mode must be one of ${VCS_MODES.join(", ")}`);
  }

  const targets = raw.sync_targets;
  if (!Array.isArray(targets)) {
    throw new SimError("config.sync_targets must be a list");
  }
  const normTargets: string[] = [];
  const seen = new Set<string>();
  for (const t of targets as unknown[]) {
    if (typeof t !== "string" || !t.trim()) {
      throw new SimError("each config.sync_targets entry must be a non-empty relative file path");
    }
    const relPath = t.trim().replace(/\\/g, "/");
    if (
      path.isAbsolute(relPath) ||
      relPath.startsWith("/") ||
      /^[A-Za-z]:/.test(relPath) ||
      relPath.split("/").includes("..") ||
      relPath.endsWith("/") ||
      relPath.endsWith("/.")
    ) {
      throw new SimError(`sync target ${JSON.stringify(relPath)} must be a relative file path inside the project`);
    }
    const key = path.posix.normalize(relPath);
    if (key === "." || key === "") {
      throw new SimError(`sync target ${JSON.stringify(relPath)} must be a relative file path inside the project`);
    }
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    normTargets.push(key);
  }

  return {
    version,
    project: raw.project,
    tools_dir: toolsDir,
    skills_dir: skillsDir,
    tool_gate_mode: raw.tool_gate_mode as ToolGateMode,
    tools_ignore: [...ignore],
    summary_budget_chars: budget,
    vcs_mode: raw.vcs_mode as VcsMode,
    sync_targets: normTargets,
  };
}

export function loadConfig(root: string): SimConfig {
  const p = configPath(root);
  if (!isInitialized(root)) {
    throw new SimError(`${root} is not a sim-harness project (missing ${SIM_DIR}/${CONFIG_FILE}); run \`sim init\``);
  }
  const cfg = validateConfig(readJson(p));
  if (!cfg.project) {
    cfg.project = path.basename(path.resolve(root));
  }
  return cfg;
}

export function writeConfig(root: string, cfg: unknown): SimConfig {
  const validated = validateConfig(cfg);
  writeJson(configPath(root), validated);
  return validated;
}
