import type { PromoteGitActionOptions, QueueGitProvenance } from "./types.js";
export declare function dirtyNonSimFiles(worktreeDir: string, simRelPrefix: string, includeUntracked: boolean): string[];
export declare function snapshotAndCleanTrackedSim(worktreeDir: string, simRelPrefix: string): Map<string, Buffer | null>;
export declare function restoreTrackedSimSnapshot(worktreeDir: string, saved: Map<string, Buffer | null>): void;
export declare function checkNoUnfinishedGitOp(worktreeDir: string, qid: string, label: string): void;
export declare function currentBranchLabel(worktreeDir: string): string;
export declare function formatRangeShort(prov: QueueGitProvenance): string;
export declare function computeRebaseRemap(params: {
    targetDir: string;
    baseCommit: string;
    droppedCommits: string[];
    oldAfter: string[];
    otherPending: PromoteGitActionOptions["otherPending"];
}): {
    newCount: number;
    remappedIds: string[];
    remappedCommits: Map<string, {
        base_commit?: string;
        tip_commit?: string;
    }>;
};
export declare function formatRebaseRemapNote(params: {
    rangeLabel: string;
    branchLabel: string;
    newCount: number;
    remappedIds: string[];
}): string;
export declare function removeWorktreeDir(primaryTop: string, itemWorktree: string): string;
export declare function removeUnsharedBranch(params: {
    primaryTop: string;
    primaryBranch?: string;
    branch?: string;
    sharedBranchIds: string[];
    verifiedTip?: string;
    rangeLabel?: string;
}): string[];
export declare function carryOverLinkedSkillDrafts(simRoot: string, itemWorktree: string, simRelPrefix: string): string | null;
export declare function cleanupLandedLinkedWorktree(params: {
    simRoot: string;
    simRelPrefix: string;
    primaryTop: string;
    primaryBranch?: string;
    itemWorktree?: string;
    branch?: string;
    verifiedTip?: string;
    rangeLabel: string;
    sharedWtIds: string[];
    sharedBranchIds: string[];
}): string[];
export interface WorktreeContext {
    primaryBranch?: string;
    itemWorktree?: string;
    isLinkedSource: boolean;
    sharedWtIds: string[];
    sharedBranchIds: string[];
}
export declare function resolveWorktreeContext(primaryTop: string, provenance: QueueGitProvenance, otherPending: PromoteGitActionOptions["otherPending"]): WorktreeContext;
