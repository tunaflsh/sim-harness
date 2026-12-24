import * as path from "node:path";
import { SIM_DIR } from "../config.js";
import { SimError } from "../core/errors.js";
import { realpathSafe } from "../core/fs.js";
import { COMMIT_HASH_RE, detectGitWorktree, normalizeCommitShas, runGitReadOnly, verifyGitCommit, } from "../core/git.js";
import { normalizeSlashes } from "../core/utils.js";
function isSimOnlyCommit(worktreeTop, commitSha, simRoot) {
    const res = runGitReadOnly(worktreeTop, ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", commitSha]);
    if (!res.ok || !res.stdout) {
        return false;
    }
    const files = res.stdout
        .split(/\r?\n/)
        .map((f) => normalizeSlashes(f.trim()))
        .filter(Boolean);
    if (files.length === 0) {
        return false;
    }
    const simRelPrefix = simRoot ? path.relative(realpathSafe(worktreeTop), realpathSafe(simRoot)) : "";
    const simPrefix = simRelPrefix && !simRelPrefix.startsWith("..") ? `${normalizeSlashes(simRelPrefix).replace(/\/+$/, "")}/${SIM_DIR}` : SIM_DIR;
    return files.every((f) => f === simPrefix || f.startsWith(`${simPrefix}/`));
}
/**
 * Validate and normalize `commits` passed to `queue`.
 * Inside a Git repository, resolves every revision via `git rev-parse --verify <rev>^{commit}`
 * to its full lowercase SHA, deduplicating while preserving order.
 * Outside a Git repository, accepts valid hex commit hashes (7..64 chars).
 */
export function resolveQueueCommits(callingDir, rawCommits) {
    if (!rawCommits || rawCommits.length === 0) {
        return [];
    }
    const wt = detectGitWorktree(callingDir);
    if (!wt) {
        return normalizeCommitShas(rawCommits, "commits");
    }
    const resolved = [];
    for (const raw of rawCommits) {
        const sha = verifyGitCommit(wt.worktreeTop, raw, "commits");
        if (!resolved.includes(sha)) {
            resolved.push(sha);
        }
    }
    return resolved;
}
/**
 * Capture read-only git provenance (`worktree`, `branch`, `base_commit`, `tip_commit`)
 * for a queued attempt from the caller's working directory.
 * - Explicit `baseCommit` / `tipCommit` values are verified against git.
 * - When `baseCommit` is omitted, auto-chains from the closest ancestor pending `Q#` in the
 *   same worktree (falling back to worktree fork point / upstream / default branch / `HEAD~1`).
 * - Verifies `base_commit` is an ancestor of `tip_commit` and rejects merge commits in `base..tip`.
 */
export function resolveQueueGitProvenance(callingDir, explicit = {}, existingPending = [], simRoot) {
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
    const tipCommit = rawTip !== undefined
        ? verifyGitCommit(wt.worktreeTop, rawTip, "tip_commit")
        : headCheck.ok && COMMIT_HASH_RE.test(headCheck.stdout)
            ? headCheck.stdout.toLowerCase()
            : undefined;
    let baseCommit;
    if (rawBase !== undefined) {
        baseCommit = verifyGitCommit(wt.worktreeTop, rawBase, "base_commit");
    }
    else if (tipCommit !== undefined) {
        // 1. Auto-chain from the closest pending Q# in the same worktree whose tip_commit is an ancestor of tipCommit.
        const wtCanon = realpathSafe(wt.worktreeTop);
        let bestChainTip;
        let bestChainDist = Number.POSITIVE_INFINITY;
        for (const prev of existingPending) {
            if (!prev.worktree || !prev.tip_commit)
                continue;
            if (realpathSafe(prev.worktree) !== wtCanon)
                continue;
            const prevTip = prev.tip_commit.trim().toLowerCase();
            if (!COMMIT_HASH_RE.test(prevTip))
                continue;
            if (!runGitReadOnly(wt.worktreeTop, ["merge-base", "--is-ancestor", prevTip, tipCommit]).ok)
                continue;
            const distRes = runGitReadOnly(wt.worktreeTop, ["rev-list", "--count", `${prevTip}..${tipCommit}`]);
            if (!distRes.ok)
                continue;
            const dist = Number(distRes.stdout);
            if (Number.isFinite(dist) && dist <= bestChainDist) {
                bestChainDist = dist;
                bestChainTip = prevTip;
            }
        }
        if (bestChainTip !== undefined) {
            baseCommit = bestChainTip;
        }
        else if (wt.isLinked) {
            const primaryHead = runGitReadOnly(wt.primaryTop, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
            if (primaryHead.ok && COMMIT_HASH_RE.test(primaryHead.stdout)) {
                const mb = runGitReadOnly(wt.worktreeTop, ["merge-base", primaryHead.stdout, tipCommit]);
                if (mb.ok && COMMIT_HASH_RE.test(mb.stdout)) {
                    baseCommit = mb.stdout.toLowerCase();
                }
            }
        }
        else {
            if (isSimOnlyCommit(wt.worktreeTop, tipCommit, simRoot)) {
                baseCommit = tipCommit;
            }
            else {
                const mbUpstream = runGitReadOnly(wt.worktreeTop, ["merge-base", "@{upstream}", tipCommit]);
                if (mbUpstream.ok && COMMIT_HASH_RE.test(mbUpstream.stdout) && mbUpstream.stdout.toLowerCase() !== tipCommit) {
                    baseCommit = mbUpstream.stdout.toLowerCase();
                }
                else if (branch && branch !== "main" && branch !== "master") {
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
                else if (baseCommit !== tipCommit) {
                    // Clamp primary auto-range at the newest SIM-only commit (e.g. a previous tracked
                    // ledger auto-commit) so unpushed promoted fixes and `.sim/ledger.json` are not swept in.
                    const spanRes = runGitReadOnly(wt.worktreeTop, ["rev-list", "--max-count=200", `${baseCommit}..${tipCommit}`]);
                    if (spanRes.ok && spanRes.stdout) {
                        const commitsInSpan = spanRes.stdout.split(/\r?\n/).filter(Boolean);
                        for (let idx = 1; idx < commitsInSpan.length; idx += 1) {
                            const sha = commitsInSpan[idx].toLowerCase();
                            if (isSimOnlyCommit(wt.worktreeTop, sha, simRoot)) {
                                baseCommit = sha;
                                break;
                            }
                        }
                    }
                }
            }
        }
    }
    if (baseCommit !== undefined && tipCommit !== undefined) {
        const anc = runGitReadOnly(wt.worktreeTop, ["merge-base", "--is-ancestor", baseCommit, tipCommit]);
        if (!anc.ok) {
            throw new SimError(`base_commit (${baseCommit.slice(0, 7)}) is not an ancestor of tip_commit (${tipCommit.slice(0, 7)})`);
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
                throw new SimError(`commit range ${baseShort}..${tipShort} contains merge commit(s) (${mergeShas.join(", ")}); \`record\` promotion requires linear history for cherry-pick/rebase. ` +
                    `Linearize before recording: squash (\`git reset --soft ${baseShort} && git commit\`), rebase onto ${baseShort} (\`git rebase ${baseShort}\`), ` +
                    `or cherry-pick the non-merge commits onto a clean branch from ${baseShort}.`);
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
