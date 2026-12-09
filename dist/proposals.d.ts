export declare const PROPOSALS_FILE = "proposals.json";
export declare const PROPOSALS_VERSION = 1;
export declare const PROPOSE_ACTIONS: readonly ["prepare", "status"];
export type ProposeAction = (typeof PROPOSE_ACTIONS)[number];
export declare const MIN_PROPOSE_COUNT = 2;
export declare const MAX_PROPOSE_COUNT = 5;
export declare const DEFAULT_PROPOSE_COUNT = 3;
export interface ProposalSlot {
    index: number;
    branch: string;
    worktree: string;
}
export interface ProposalBatch {
    id: string;
    base_commit: string;
    created_at: string;
    goal: string;
    baseline?: string;
    eval_cmd?: string;
    setup_cmd?: string;
    slots: ProposalSlot[];
}
export interface ProposalStore {
    version: number;
    next_id: number;
    batches: ProposalBatch[];
}
export declare function proposalsPath(root: string): string;
export declare function isBatchId(text: unknown): boolean;
export declare function canonicalBatchId(text: unknown): string;
export declare function batchIdNum(bid: string): number;
export declare function sanitizeDirSegment(raw?: string, fallback?: string): string;
export declare function newProposalStore(): ProposalStore;
export declare function normalizeProposalStore(data: unknown): ProposalStore;
export declare function loadProposalStore(root: string): ProposalStore;
export declare function saveProposalStore(root: string, store: ProposalStore): void;
export declare function getProposalBatch(store: ProposalStore, bid: unknown): ProposalBatch;
export declare function resolveProposalBatch(store: ProposalStore, bid?: unknown): ProposalBatch;
export declare function removeProposalBatch(store: ProposalStore, bid: unknown): ProposalBatch;
