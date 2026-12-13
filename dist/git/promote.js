import * as fs from "node:fs";
import * as path from "node:path";
import { SIM_DIR } from "../config.js";
import { SimError } from "../core/errors.js";
import { realpathSafe } from "../core/fs.js";
import { COMMIT_HASH_RE, detectGitWorktree, listConflictedFiles, resolveGitDir, runGit, verifyGitCommit, } from "../core/git.js";
import { normalizeSlashes } from "../core/utils.js";
import { LEDGER_FILE } from "../ledger/store.js";
import { OnPushedGuardError, PromoteConflictError, } from "./types.js";
import { checkNoUnfinishedGitOp, cleanupLandedLinkedWorktree, computeRebaseRemap, currentBranchLabel, dirtyNonSimFiles, formatRangeShort, formatRebaseRemapNote, removeUnsharedBranch, removeWorktreeDir, resolveWorktreeContext, restoreTrackedSimSnapshot, snapshotAndCleanTrackedSim, } from "./worktree-helpers.js";
function listCommitRangeChronological(repoDir, fromExclusive, toInclusive) {
    const res = runGit(repoDir, ["rev-list", "--reverse", `${fromExclusive}..${toInclusive}`]);
    if (!res.ok || !res.stdout)
        return [];
    return res.stdout
        .split(/\r?\n/)
        .map((line) => line.trim().toLowerCase())
        .filter((sha) => COMMIT_HASH_RE.test(sha));
}
function formatConflictMessage(params) {
    const { title, conflicts, qid, abortCmd, retryVerb = "call" } = params;
    const filesBlock = `  conflicted files:\n${conflicts.map((f) => `    - ${f}`).join("\n")}`;
    const action = abortCmd
        ? `Resolve the conflicts and run \`git add <files>\`, then ${retryVerb} \`record\` for ${qid} with \`continue: true\` (\`sim record ${qid} --continue\`) — or abort with \`${abortCmd}\`.`
        : `Resolve and stage them with \`git add <files>\`, then ${retryVerb} \`record\` for ${qid} with \`continue: true\` (\`sim record ${qid} --continue\`).`;
    return `${title}:\n${filesBlock}\n${action}`;
}
function dropCommitsFromWorktree(params) {
    const { targetDir, simRelPrefix, qid, baseCommit, tipCommit, rangeLabel, onPushed, otherPending } = params;
    const notes = [];
    const remappedCommits = new Map();
    const countRes = runGit(targetDir, ["rev-list", "--count", `${baseCommit}..${tipCommit}`]);
    if (!countRes.ok || Number(countRes.stdout) <= 0) {
        return { notes, remappedCommits };
    }
    const dirty = dirtyNonSimFiles(targetDir, simRelPrefix, false);
    if (dirty.length > 0) {
        const preview = dirty.slice(0, 5).join(", ") + (dirty.length > 5 ? ", …" : "");
        throw new SimError(`worktree (${targetDir}) has uncommitted changes (${preview}); commit or stash them before removing ${qid}`);
    }
    const branchLabel = currentBranchLabel(targetDir);
    const currentHead = runGit(targetDir, ["rev-parse", "HEAD"]).stdout.toLowerCase();
    // Guard against rewriting any commit in `baseCommit..tipCommit` already pushed to an upstream tracking branch.
    const upstreamRes = runGit(targetDir, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
    if (upstreamRes.ok && upstreamRes.stdout) {
        const rangeChron = listCommitRangeChronological(targetDir, baseCommit, tipCommit);
        const oldestInRange = rangeChron[0] ?? tipCommit;
        if (runGit(targetDir, ["merge-base", "--is-ancestor", oldestInRange, "@{upstream}"]).ok) {
            if (!onPushed) {
                throw new OnPushedGuardError(`commits for ${qid} (${rangeLabel}) are already pushed to ${upstreamRes.stdout}. ` +
                    `Ask the user whether to add a non-rewriting revert commit or force-rewrite history, then re-run \`record\` for ${qid} with ` +
                    `\`on_pushed: "revert"\` (\`--on-pushed revert\`) or \`on_pushed: "rewrite"\` (\`--on-pushed rewrite\`, requires force-pushing ${upstreamRes.stdout}).`);
            }
            if (onPushed === "revert") {
                const savedSim = snapshotAndCleanTrackedSim(targetDir, simRelPrefix);
                let revertConflicted = false;
                try {
                    const revRes = runGit(targetDir, [
                        "-c",
                        "commit.gpgsign=false",
                        "revert",
                        "--no-edit",
                        `${baseCommit}..${tipCommit}`,
                    ]);
                    if (!revRes.ok) {
                        const conflicts = listConflictedFiles(targetDir);
                        if (conflicts.length > 0) {
                            revertConflicted = true;
                            throw new PromoteConflictError(formatConflictMessage({
                                title: `revert conflict while reverting ${qid} (${rangeLabel}) on ${targetDir}`,
                                conflicts,
                                qid,
                                abortCmd: "git revert --abort",
                            }), {
                                kind: "revert",
                                target_dir: realpathSafe(targetDir),
                                head_before: currentHead,
                                base_commit: baseCommit,
                                tip_commit: tipCommit,
                                dismiss: false,
                            });
                        }
                        throw new SimError(`git revert failed while removing ${qid}: ${revRes.stderr || revRes.stdout || "unknown error"}`);
                    }
                }
                finally {
                    if (!revertConflicted) {
                        restoreTrackedSimSnapshot(targetDir, savedSim);
                    }
                }
                notes.push(`reverted ${rangeLabel} on ${branchLabel} via non-rewriting revert commit`);
                return { notes, remappedCommits };
            }
            // onPushed === "rewrite": proceed with local reset/rebase rewrite below.
        }
    }
    const droppedRes = runGit(targetDir, ["rev-list", `${baseCommit}..${tipCommit}`]);
    const droppedCommits = droppedRes.ok && droppedRes.stdout
        ? droppedRes.stdout
            .split(/\r?\n/)
            .filter(Boolean)
            .map((s) => s.toLowerCase())
        : [];
    const oldAfterRes = runGit(targetDir, ["rev-list", "--reverse", `${tipCommit}..HEAD`]);
    const oldAfter = oldAfterRes.ok && oldAfterRes.stdout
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
                throw new SimError(`git reset failed while removing ${qid}: ${resetRes.stderr || resetRes.stdout || "unknown error"}`);
            }
            notes.push(`removed ${rangeLabel} from ${branchLabel} (reset to ${baseCommit.slice(0, 7)})`);
        }
        finally {
            restoreTrackedSimSnapshot(targetDir, savedSim);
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
            throw new PromoteConflictError(formatConflictMessage({
                title: `rebase conflict while removing ${qid} (${rangeLabel}) from ${targetDir}`,
                conflicts,
                qid,
                abortCmd: "git rebase --abort",
            }), {
                kind: "rebase",
                target_dir: realpathSafe(targetDir),
                head_before: currentHead,
                base_commit: baseCommit,
                tip_commit: tipCommit,
                dropped_commits: droppedCommits,
                old_after: oldAfter,
                dismiss: false,
            });
        }
        throw new SimError(`git rebase failed while removing ${qid}: ${rebaseRes.stderr || rebaseRes.stdout || "unknown error"}`);
    }
    const remap = computeRebaseRemap({ targetDir, baseCommit, droppedCommits, oldAfter, otherPending });
    notes.push(formatRebaseRemapNote({
        rangeLabel,
        branchLabel,
        newCount: remap.newCount,
        remappedIds: remap.remappedIds,
    }));
    return { notes, remappedCommits: remap.remappedCommits };
}
function continueGitConflictOp(params) {
    const { targetDir, qid, pendingOp, inProgress, gitSubcommand, conflictTitle, abortCmd, isAborted } = params;
    if (inProgress) {
        const unresolved = listConflictedFiles(targetDir);
        if (unresolved.length > 0) {
            throw new SimError(formatConflictMessage({
                title: `unresolved ${gitSubcommand} conflict(s) remain for ${qid}`,
                conflicts: unresolved,
                qid,
                retryVerb: "re-run",
            }));
        }
        const contRes = runGit(targetDir, ["-c", "commit.gpgsign=false", gitSubcommand, "--continue"], {
            GIT_EDITOR: "true",
        });
        if (!contRes.ok) {
            const nextConflicts = listConflictedFiles(targetDir);
            if (nextConflicts.length > 0) {
                throw new PromoteConflictError(formatConflictMessage({
                    title: conflictTitle,
                    conflicts: nextConflicts,
                    qid,
                    abortCmd,
                }), pendingOp);
            }
            throw new SimError(`git ${gitSubcommand} --continue failed for ${qid}: ${contRes.stderr || contRes.stdout || "unknown error"}`);
        }
        return { aborted: false };
    }
    return { aborted: isAborted() };
}
/**
 * Execute Git state management for `promote` (accepting or dismissing a queued `Q#` entry):
 * - `"land"`: cherry-picks unlanded `base_commit..tip_commit` onto the primary worktree
 *   (`git cherry-pick`), reporting cherry-pick conflicts cleanly (leaving `Q#` queued and the
 *   conflict state intact for the agent), then cleans up unshared linked worktrees and branches.
 * - `"drop"`: removes unshared linked worktrees/branches without landing, or removes commits
 *   via `git reset --hard <base>`, `git rebase --onto <base> <tip>` (remapping later pending `Q#`
 *   entries), or non-rewriting `git revert` when `on_pushed: "revert"` is requested on pushed commits.
 */
export function applyPromoteGitAction(options) {
    const { simRoot, qid, provenance, mode, onPushed, otherPending } = options;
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
    const { primaryBranch, itemWorktree, isLinkedSource, sharedWtIds, sharedBranchIds } = resolveWorktreeContext(primaryTop, provenance, otherPending);
    const rangeLabel = formatRangeShort(provenance);
    const notes = [];
    if (mode === "land") {
        if (isLinkedSource && itemWorktree && fs.existsSync(itemWorktree)) {
            checkNoUnfinishedGitOp(itemWorktree, qid, "linked worktree");
            const dirtyWt = dirtyNonSimFiles(itemWorktree, simRelPrefix, true);
            if (dirtyWt.length > 0) {
                const preview = dirtyWt.slice(0, 5).join(", ") + (dirtyWt.length > 5 ? ", …" : "");
                throw new SimError(`linked worktree (${itemWorktree}) has uncommitted changes (${preview}); commit or discard them before promoting ${qid}`);
            }
        }
        let verifiedTip;
        let landedCommits = [];
        if (provenance.tip_commit) {
            const tipCommit = verifyGitCommit(primaryTop, provenance.tip_commit, "tip_commit");
            verifiedTip = tipCommit;
            const alreadyLanded = runGit(primaryTop, ["merge-base", "--is-ancestor", tipCommit, "HEAD"]).ok;
            if (!alreadyLanded) {
                let pickTarget = tipCommit;
                let verifiedBase;
                if (provenance.base_commit) {
                    verifiedBase = verifyGitCommit(primaryTop, provenance.base_commit, "base_commit");
                    if (verifiedBase === tipCommit) {
                        pickTarget = null;
                    }
                    else {
                        const countRes = runGit(primaryTop, ["rev-list", "--count", `${verifiedBase}..${tipCommit}`]);
                        pickTarget = countRes.ok && Number(countRes.stdout) > 0 ? `${verifiedBase}..${tipCommit}` : null;
                    }
                }
                if (pickTarget !== null) {
                    const dirtyPrimary = dirtyNonSimFiles(primaryTop, simRelPrefix, false);
                    if (dirtyPrimary.length > 0) {
                        const preview = dirtyPrimary.slice(0, 5).join(", ") + (dirtyPrimary.length > 5 ? ", …" : "");
                        throw new SimError(`primary worktree (${primaryTop}) has uncommitted changes (${preview}); commit or stash them before landing ${qid}`);
                    }
                    const headBefore = runGit(primaryTop, ["rev-parse", "HEAD"]).stdout.toLowerCase();
                    const savedSim = snapshotAndCleanTrackedSim(primaryTop, simRelPrefix);
                    let cpConflicted = false;
                    try {
                        const cpRes = runGit(primaryTop, ["-c", "commit.gpgsign=false", "cherry-pick", pickTarget]);
                        if (!cpRes.ok) {
                            const conflicts = listConflictedFiles(primaryTop);
                            if (conflicts.length > 0) {
                                cpConflicted = true;
                                throw new PromoteConflictError(formatConflictMessage({
                                    title: `cherry-pick conflict while landing ${qid} (${rangeLabel || tipCommit.slice(0, 7)}) into ${primaryTop}`,
                                    conflicts,
                                    qid,
                                    abortCmd: "git cherry-pick --abort",
                                }), {
                                    kind: "cherry-pick",
                                    target_dir: primaryTop,
                                    head_before: headBefore,
                                    ...(verifiedBase ? { base_commit: verifiedBase } : {}),
                                    tip_commit: tipCommit,
                                    dismiss: false,
                                });
                            }
                            throw new SimError(`git cherry-pick failed while landing ${qid}: ${cpRes.stderr || cpRes.stdout || "unknown error"}`);
                        }
                    }
                    finally {
                        if (!cpConflicted) {
                            restoreTrackedSimSnapshot(primaryTop, savedSim);
                        }
                    }
                    landedCommits = listCommitRangeChronological(primaryTop, headBefore, "HEAD");
                    notes.push(`cherry-picked ${rangeLabel || tipCommit.slice(0, 7)} onto ${primaryBranch ?? "HEAD"}`);
                }
            }
            else if (provenance.base_commit) {
                const baseCommit = verifyGitCommit(primaryTop, provenance.base_commit, "base_commit");
                if (baseCommit !== tipCommit) {
                    landedCommits = listCommitRangeChronological(primaryTop, baseCommit, tipCommit);
                }
            }
            else {
                landedCommits = [tipCommit];
            }
        }
        if (isLinkedSource) {
            notes.push(...cleanupLandedLinkedWorktree({
                simRoot,
                simRelPrefix,
                primaryTop,
                primaryBranch,
                itemWorktree,
                branch: provenance.branch,
                verifiedTip,
                rangeLabel,
                sharedWtIds,
                sharedBranchIds,
            }));
        }
        return {
            notes,
            ...(landedCommits.length > 0 ? { landedCommits } : {}),
        };
    }
    // mode === "drop" (dismiss or reverted: true)
    if (isLinkedSource) {
        if (itemWorktree && sharedWtIds.length > 0) {
            // Shared linked worktree: excise this Q#'s commits via reset/rebase and remap remaining Q# entries on the branch!
            let remappedCommits;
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
                        onPushed,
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
        if (itemWorktree) {
            if (fs.existsSync(itemWorktree)) {
                notes.push(removeWorktreeDir(primaryTop, itemWorktree));
            }
            else {
                runGit(primaryTop, ["worktree", "prune"]);
            }
        }
        notes.push(...removeUnsharedBranch({
            primaryTop,
            primaryBranch,
            branch: provenance.branch,
            sharedBranchIds,
        }));
        return { notes };
    }
    // Primary worktree drop: excise commits via git reset --hard (if at HEAD) or git rebase --onto (rebasing later commits + remapping Q#)
    if (provenance.tip_commit) {
        const tipCommit = verifyGitCommit(primaryTop, provenance.tip_commit, "tip_commit");
        const onPrimaryHead = runGit(primaryTop, ["merge-base", "--is-ancestor", tipCommit, "HEAD"]).ok;
        if (!onPrimaryHead) {
            notes.push(...removeUnsharedBranch({
                primaryTop,
                primaryBranch,
                branch: provenance.branch,
                sharedBranchIds,
            }));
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
                onPushed,
                otherPending,
            });
        }
    }
    return { notes };
}
/**
 * Resume an interrupted cherry-pick, revert, or rebase conflict for `promote --continue` (`continue: true`):
 * - If git is still paused on the conflict (or has a pending multi-commit sequencer), runs
 *   `git cherry-pick --continue` / `git revert --continue` / `git rebase --continue`
 *   (throwing `PromoteConflictError` again if a subsequent commit in a multi-commit range also conflicts).
 * - If the user aborted (`git cherry-pick --abort` / `git revert --abort` / `git rebase --abort`),
 *   returns `{ aborted: true }` so callers can clear `pending_git_op` and report cleanly.
 * - Once complete, finishes linked worktree/branch cleanup (for cherry-pick) or remaps stacked `Q#`
 *   commits (for rebase).
 */
export function continuePromoteGitAction(options) {
    const { simRoot, qid, provenance, pendingOp, otherPending } = options;
    const wt = detectGitWorktree(simRoot);
    if (!wt) {
        throw new SimError(`cannot continue git operation for ${qid} outside a git repository`);
    }
    const primaryTop = realpathSafe(wt.primaryTop);
    const simRelPrefix = path.relative(primaryTop, realpathSafe(simRoot));
    const targetDir = realpathSafe(pendingOp.target_dir);
    const gitDirAbs = resolveGitDir(targetDir);
    const { primaryBranch, itemWorktree, isLinkedSource, sharedWtIds, sharedBranchIds } = resolveWorktreeContext(primaryTop, provenance, otherPending);
    const rangeLabel = formatRangeShort({
        base_commit: pendingOp.base_commit ?? provenance.base_commit,
        tip_commit: pendingOp.tip_commit,
    });
    const notes = [];
    if (pendingOp.kind === "cherry-pick") {
        const { aborted } = continueGitConflictOp({
            targetDir,
            qid,
            pendingOp,
            inProgress: fs.existsSync(path.join(gitDirAbs, "CHERRY_PICK_HEAD")) ||
                fs.existsSync(path.join(gitDirAbs, "sequencer", "todo")),
            gitSubcommand: "cherry-pick",
            conflictTitle: `cherry-pick conflict while continuing ${qid} (${rangeLabel}) into ${targetDir}`,
            abortCmd: "git cherry-pick --abort",
            isAborted: () => {
                const curHead = runGit(targetDir, ["rev-parse", "HEAD"]).stdout.toLowerCase();
                return curHead === pendingOp.head_before.toLowerCase();
            },
        });
        if (aborted) {
            return { notes: [], aborted: true };
        }
        const landedCommits = listCommitRangeChronological(targetDir, pendingOp.head_before, "HEAD");
        notes.push(`cherry-picked ${rangeLabel || pendingOp.tip_commit.slice(0, 7)} onto ${primaryBranch ?? "HEAD"}`);
        if (isLinkedSource) {
            notes.push(...cleanupLandedLinkedWorktree({
                simRoot,
                simRelPrefix,
                primaryTop,
                primaryBranch,
                itemWorktree,
                branch: provenance.branch,
                verifiedTip: pendingOp.tip_commit,
                rangeLabel,
                sharedWtIds,
                sharedBranchIds,
            }));
        }
        return {
            notes,
            ...(landedCommits.length > 0 ? { landedCommits } : {}),
        };
    }
    if (pendingOp.kind === "revert") {
        const { aborted } = continueGitConflictOp({
            targetDir,
            qid,
            pendingOp,
            inProgress: fs.existsSync(path.join(gitDirAbs, "REVERT_HEAD")) ||
                fs.existsSync(path.join(gitDirAbs, "sequencer", "todo")),
            gitSubcommand: "revert",
            conflictTitle: `revert conflict while continuing revert of ${qid} (${rangeLabel}) on ${targetDir}`,
            abortCmd: "git revert --abort",
            isAborted: () => {
                const curHead = runGit(targetDir, ["rev-parse", "HEAD"]).stdout.toLowerCase();
                return curHead === pendingOp.head_before.toLowerCase();
            },
        });
        if (aborted) {
            return { notes: [], aborted: true };
        }
        const branchLabel = currentBranchLabel(targetDir);
        notes.push(`reverted ${rangeLabel} on ${branchLabel} via non-rewriting revert commit`);
        if (isLinkedSource && itemWorktree && sharedWtIds.length > 0) {
            notes.push(`kept worktree ${itemWorktree} (still referenced by ${sharedWtIds.join(", ")})`);
        }
        return { notes };
    }
    // pendingOp.kind === "rebase"
    const { aborted } = continueGitConflictOp({
        targetDir,
        qid,
        pendingOp,
        inProgress: fs.existsSync(path.join(gitDirAbs, "rebase-merge")) || fs.existsSync(path.join(gitDirAbs, "rebase-apply")),
        gitSubcommand: "rebase",
        conflictTitle: `rebase conflict while continuing removal of ${qid} (${rangeLabel}) from ${targetDir}`,
        abortCmd: "git rebase --abort",
        // If tip_commit is still an ancestor of HEAD, the rebase was aborted!
        isAborted: () => runGit(targetDir, ["merge-base", "--is-ancestor", pendingOp.tip_commit, "HEAD"]).ok,
    });
    if (aborted) {
        return { notes: [], aborted: true };
    }
    const branchLabel = currentBranchLabel(targetDir);
    const baseCommit = pendingOp.base_commit ?? provenance.base_commit;
    let remappedCommits;
    if (baseCommit) {
        const remap = computeRebaseRemap({
            targetDir,
            baseCommit,
            droppedCommits: pendingOp.dropped_commits ?? [],
            oldAfter: pendingOp.old_after ?? [],
            otherPending,
        });
        remappedCommits = remap.remappedCommits;
        notes.push(formatRebaseRemapNote({
            rangeLabel,
            branchLabel,
            newCount: remap.newCount,
            remappedIds: remap.remappedIds,
        }));
    }
    else {
        notes.push(`removed ${rangeLabel} from ${branchLabel}`);
    }
    if (isLinkedSource && itemWorktree && sharedWtIds.length > 0) {
        notes.push(`kept worktree ${itemWorktree} (still referenced by ${sharedWtIds.join(", ")})`);
    }
    return { notes, remappedCommits };
}
/**
 * Automatically stage and commit only `.sim/ledger.json` when `vcs_mode === "tracked"`
 * inside an initialized Git repository with an existing `HEAD`.
 * Uses `git commit --only` so unrelated staged files and transient `.sim/queue.json` are never swept in.
 */
export function commitLedgerIfTracked(simRoot, cfg, message) {
    if (cfg.vcs_mode !== "tracked") {
        return null;
    }
    const wt = detectGitWorktree(simRoot);
    if (!wt) {
        return null;
    }
    const primaryTop = realpathSafe(wt.primaryTop);
    const headRes = runGit(primaryTop, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    if (headRes.missingGit || !headRes.ok) {
        return null;
    }
    const simRelPrefix = path.relative(primaryTop, realpathSafe(simRoot));
    const ledgerRel = normalizeSlashes(simRelPrefix ? path.join(simRelPrefix, SIM_DIR, LEDGER_FILE) : path.join(SIM_DIR, LEDGER_FILE));
    const st = runGit(primaryTop, ["status", "--porcelain", "--", ledgerRel]);
    if (!st.ok || !st.stdout) {
        return null;
    }
    const addRes = runGit(primaryTop, ["add", "--", ledgerRel]);
    if (!addRes.ok) {
        throw new SimError(`git add failed for ${ledgerRel}: ${addRes.stderr || addRes.stdout || "unknown error"}`);
    }
    const commitRes = runGit(primaryTop, ["-c", "commit.gpgsign=false", "commit", "--only", "-m", message, "--", ledgerRel]);
    if (!commitRes.ok) {
        throw new SimError(`git commit failed for ${ledgerRel}: ${commitRes.stderr || commitRes.stdout || "unknown error"}`);
    }
    const shortSha = runGit(primaryTop, ["rev-parse", "--short", "HEAD"]);
    return `committed ${ledgerRel}${shortSha.ok && shortSha.stdout ? ` (${shortSha.stdout})` : ""}`;
}
