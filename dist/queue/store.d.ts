import { type Queue, type QueueItem } from "./types.js";
export declare function isQueueId(text: unknown): boolean;
export declare function canonicalQueueId(text: unknown): string;
export declare function queueIdNum(qid: string): number;
export declare function newQueue(): Queue;
export declare function normalizeQueue(data: unknown): Queue;
export declare function loadQueue(root: string): Queue;
export declare function saveQueue(root: string, queue: Queue): void;
export declare function getQueueItem(queue: Queue, qid: unknown): QueueItem;
export declare function removeQueueItem(queue: Queue, qid: unknown): QueueItem;
export declare function applyQueueRemap(queue: Queue, remapped?: Map<string, {
    base_commit?: string;
    tip_commit?: string;
}>): void;
