import { type EnqueueInput, type EnqueueResult, type Queue, type QueueItem } from "./types.js";
export declare function enqueueAttempt(queue: Queue, input: EnqueueInput): EnqueueResult;
export declare function renderQueueSummary(queue: Queue): string[];
export declare function renderQueueShow(item: QueueItem): string;
