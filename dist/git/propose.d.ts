import type { ProposalBatch, ProposalSlot } from "../proposals.js";
import { type QueueItem } from "../queue.js";
export declare const PROPOSE_DIR_ENV = "SIM_PROPOSE_DIR";
export declare const PROPOSE_DIR_GIT_KEY = "sim.proposeDir";
export interface PrepareProposalWorktreesOptions {
    simRoot: string;
    callingDir: string;
    batchId: string;
    count: number;
    parentDir?: string;
}
export interface PrepareProposalWorktreesResult {
    baseCommit: string;
    parentDir: string;
    slots: ProposalSlot[];
}
export interface ProposalSlotCandidate {
    id: string;
    what: string;
    predicted?: string;
    files: string[];
    verdict?: string;
    base_commit?: string;
    tip_commit?: string;
    diff_stat: string;
}
export interface ProposalSlotStatus {
    index: number;
    branch: string;
    worktree: string;
    exists: boolean;
    branch_exists: boolean;
    clean: boolean;
    commits_ahead: number;
    has_merges: boolean;
    symlinked_node_modules: boolean;
    head_commit?: string;
    queue_ids: string[];
    queue_states: string[];
    candidates: ProposalSlotCandidate[];
    ready: boolean;
    issues: string[];
}
export interface ProposalBatchStatus {
    id: string;
    base_commit: string;
    created_at: string;
    goal: string;
    baseline?: string;
    eval_cmd?: string;
    setup_cmd?: string;
    slots: ProposalSlotStatus[];
}
export interface RemoveProposalSlotResult {
    removedWorktree: boolean;
    removedBranch: boolean;
    notes: string[];
}
export declare function requirePrimaryGitWorktree(callingDir: string, actionLabel: string): {
    primaryTop: string;
    primaryBranch?: string;
};
export declare function hasSymlinkedNodeModules(worktreeDir: string, simRelPrefix?: string): boolean;
export declare function readCandidateDiffStat(repoDir: string, baseCommit?: string, tipCommit?: string): string;
export declare function findMatchingQueueItems(slot: ProposalSlot, queueItems: QueueItem[]): QueueItem[];
export declare function proposeProjectDirName(canonSimRoot: string): string;
export declare function resolveProposeParentDir(options: {
    simRoot: string;
    primaryTop: string;
    env?: NodeJS.ProcessEnv;
}): string;
export declare function prepareProposalWorktrees(options: PrepareProposalWorktreesOptions): PrepareProposalWorktreesResult;
export declare function inspectProposalBatch(simRoot: string, batch: ProposalBatch, queueItems: QueueItem[]): ProposalBatchStatus;
export declare function removeProposalSlot(primaryTop: string, primaryBranch: string | undefined, slot: ProposalSlot, simRoot?: string): RemoveProposalSlotResult;
