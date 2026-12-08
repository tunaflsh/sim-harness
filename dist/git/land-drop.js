import * as fs from "node:fs";
import * as path from "node:path";
import { SimError } from "../core/errors.js";
import { realpathSafe } from "../core/fs.js";
import { detectGitWorktree, listConflictedFiles, runGit, verifyGitCommit } from "../core/git.js";
import { PromoteConflictError } from "./types.js";
import { checkNoUnfinishedGitOp, cleanupLandedLinkedWorktree, computeRebaseRemap, dirtyNonSimFiles, formatRangeShort, removeUnsharedBranch, resolveWorktreeContext, restoreTrackedSimSnapshot, snapshotAndCleanTrackedSim, } from "./worktree-helpers.js";
export function dropCommitsFromWorktree(params) {
    const { targetDir, simRelPrefix, qid, baseCommit, tipCommit, rangeLabel, otherPending } = params;
    const notes = [];
    const remappedCommits = new Map();
    const countRes = runGit(targetDir, ["rev-list", "--count", `${baseCommit}..${tipCommit}`]);
    if (!countRes.ok || Number(countRes.stdout) <= 0) {
        return { notes, remappedCommits };
    }
    // Guard against rewriting commits already pushed to an upstream tracking branch.
    const upstreamRes = runGit(targetDir, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
    if (upstreamRes.ok && upstreamRes.stdout) {
        if (runGit(targetDir, ["merge-base", "--is-ancestor", tipCommit, "@{upstream}"]).ok) {
            throw new SimError(`commits for ${qid} (${rangeLabel}) are already pushed to ${upstreamRes.stdout}; refusing to rewrite published history — revert manually or pass git: false / --no-git`);
        }
    }
    const dirty = dirtyNonSimFiles(targetDir, simRelPrefix, false);
    if (dirty.length > 0) {
        const preview = dirty.slice(0, 5).join(", ") + (dirty.length > 5 ? ", …" : "");
        throw new SimError(`worktree (${targetDir}) has uncommitted changes (${preview}); commit or stash them before removing ${qid} (or pass git: false / --no-git)`);
    }
    const branchRes = runGit(targetDir, ["symbolic-ref", "--short", "HEAD"]);
    const branchLabel = branchRes.ok && branchRes.stdout ? branchRes.stdout : "HEAD";
    const currentHead = runGit(targetDir, ["rev-parse", "HEAD"]).stdout.toLowerCase();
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
            throw new PromoteConflictError(`rebase conflict while removing ${qid} (${rangeLabel}) from ${targetDir}:\n` +
                `  conflicted files:\n${conflicts.map((f) => `    - ${f}`).join("\n")}\n` +
                `Resolve the conflicts and run \`git add <files>\`, then call \`promote\` for ${qid} with \`continue: true\` (\`sim promote ${qid} --continue\`) — or abort with \`git rebase --abort\`.`, {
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
export function applyPromoteGitAction(options) {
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
    const { primaryBranch, itemWorktree, isLinkedSource, sharedWtIds, sharedBranchIds } = resolveWorktreeContext(primaryTop, provenance, otherPending);
    const rangeLabel = formatRangeShort(provenance);
    const notes = [];
    if (mode === "land") {
        if (isLinkedSource && itemWorktree && fs.existsSync(itemWorktree)) {
            checkNoUnfinishedGitOp(itemWorktree, qid, "linked worktree");
            const dirtyWt = dirtyNonSimFiles(itemWorktree, simRelPrefix, true);
            if (dirtyWt.length > 0) {
                const preview = dirtyWt.slice(0, 5).join(", ") + (dirtyWt.length > 5 ? ", …" : "");
                throw new SimError(`linked worktree (${itemWorktree}) has uncommitted changes (${preview}); commit or discard them before promoting ${qid} (or pass git: false / --no-git)`);
            }
        }
        let verifiedTip;
        if (provenance.tip_commit) {
            const tipCommit = verifyGitCommit(primaryTop, provenance.tip_commit, "tip_commit");
            verifiedTip = tipCommit;
            const alreadyLanded = runGit(primaryTop, ["merge-base", "--is-ancestor", tipCommit, "HEAD"]).ok;
            if (!alreadyLanded) {
                let pickTarget = tipCommit;
                if (provenance.base_commit) {
                    const baseCommit = verifyGitCommit(primaryTop, provenance.base_commit, "base_commit");
                    if (baseCommit === tipCommit) {
                        pickTarget = null;
                    }
                    else {
                        const countRes = runGit(primaryTop, ["rev-list", "--count", `${baseCommit}..${tipCommit}`]);
                        pickTarget = countRes.ok && Number(countRes.stdout) > 0 ? `${baseCommit}..${tipCommit}` : null;
                    }
                }
                if (pickTarget !== null) {
                    const dirtyPrimary = dirtyNonSimFiles(primaryTop, simRelPrefix, false);
                    if (dirtyPrimary.length > 0) {
                        const preview = dirtyPrimary.slice(0, 5).join(", ") + (dirtyPrimary.length > 5 ? ", …" : "");
                        throw new SimError(`primary worktree (${primaryTop}) has uncommitted changes (${preview}); commit or stash them before landing ${qid} (or pass git: false / --no-git)`);
                    }
                    const headBefore = runGit(primaryTop, ["rev-parse", "HEAD"]).stdout.toLowerCase();
                    const cpRes = runGit(primaryTop, ["-c", "commit.gpgsign=false", "cherry-pick", pickTarget]);
                    if (!cpRes.ok) {
                        const conflicts = listConflictedFiles(primaryTop);
                        if (conflicts.length > 0) {
                            throw new PromoteConflictError(`cherry-pick conflict while landing ${qid} (${rangeLabel || tipCommit.slice(0, 7)}) into ${primaryTop}:\n` +
                                `  conflicted files:\n${conflicts.map((f) => `    - ${f}`).join("\n")}\n` +
                                `Resolve the conflicts and run \`git add <files>\`, then call \`promote\` for ${qid} with \`continue: true\` (\`sim promote ${qid} --continue\`) — or abort with \`git cherry-pick --abort\`.`, {
                                kind: "cherry-pick",
                                target_dir: primaryTop,
                                head_before: headBefore,
                                ...(provenance.base_commit ? { base_commit: verifyGitCommit(primaryTop, provenance.base_commit, "base_commit") } : {}),
                                tip_commit: tipCommit,
                                dismiss: false,
                            });
                        }
                        throw new SimError(`git cherry-pick failed while landing ${qid}: ${cpRes.stderr || cpRes.stdout || "unknown error"}`);
                    }
                    notes.push(`cherry-picked ${rangeLabel || tipCommit.slice(0, 7)} onto ${primaryBranch ?? "HEAD"}`);
                }
            }
        }
        if (isLinkedSource) {
            notes.push(...cleanupLandedLinkedWorktree({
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
        return { notes };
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
                otherPending,
            });
        }
    }
    return { notes };
}
