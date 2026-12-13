import { type SimConfig } from "../config.js";
import { type OnPushedMode, type PendingPromoteOverrides } from "../git/types.js";
import type { LogAttemptInput, LogResult } from "../ledger/types.js";
import { type QueueItem } from "../queue.js";
import type { ToolReport, ToolReportDict } from "../tool-gate/types.js";
export interface ExecuteQueueOptions {
    simRoot: string;
    worktreeRoot: string;
    pid?: string;
    name?: string;
    what: string;
    predicted?: string;
    observed?: string;
    verdict?: string;
    reverted?: boolean;
    files?: string[];
    evidence?: string[];
    commits?: string[];
    tags?: string[];
    timestamp?: string;
    baseCommit?: string;
    tipCommit?: string;
    backfill?: boolean;
}
export interface QueueResult {
    item: QueueItem;
    warnings: string[];
    summaryLine: string;
}
export declare function executeQueue(options: ExecuteQueueOptions): Promise<QueueResult>;
export interface PromoteMessageStyle {
    observedLabel?: string;
    verdictLabel?: string;
    rerunPromoteHint?: (qid: string) => string;
}
export declare function buildLogInputFromQueueItem(item: QueueItem, overrides: PendingPromoteOverrides, style?: PromoteMessageStyle): LogAttemptInput;
export interface PromoteQueueResult {
    dismissed: boolean;
    qid: string;
    summaryLine: string;
    gitNotes: string[];
    warnings: string[];
    logResult?: LogResult;
}
export declare function assertNotInProposalSlot(simRoot: string, callingWorktreeRoot?: string): void;
export interface ExecuteRecordOneStepOptions extends ExecuteQueueOptions {
    onPushed?: OnPushedMode;
    style?: PromoteMessageStyle;
}
export declare function executeRecordOneStep(options: ExecuteRecordOneStepOptions): Promise<PromoteQueueResult>;
export interface ExecutePromoteContinueOptions {
    simRoot: string;
    callingWorktreeRoot?: string;
    qid: string;
    dismiss?: boolean;
    overrides?: PendingPromoteOverrides;
    style?: PromoteMessageStyle;
}
export declare function executePromoteContinue(options: ExecutePromoteContinueOptions): Promise<PromoteQueueResult>;
export interface ExecutePromoteDismissOptions {
    simRoot: string;
    callingWorktreeRoot?: string;
    qid: string;
    onPushed?: OnPushedMode;
}
export declare function executePromoteDismiss(options: ExecutePromoteDismissOptions): Promise<PromoteQueueResult>;
export interface ExecutePromoteAcceptOptions {
    simRoot: string;
    callingWorktreeRoot?: string;
    qid: string;
    onPushed?: OnPushedMode;
    overrides?: PendingPromoteOverrides;
    style?: PromoteMessageStyle;
}
export declare function executePromoteAccept(options: ExecutePromoteAcceptOptions): Promise<PromoteQueueResult>;
export interface ExecuteDismissSkillOptions {
    simRoot: string;
    worktreeRoot: string;
    skill: string;
}
export interface DismissSkillResult {
    path: string;
    summaryLine: string;
}
export declare function executeDismissSkill(options: ExecuteDismissSkillOptions): Promise<DismissSkillResult>;
export interface ExecutePromoteSkillsOptions {
    simRoot: string;
    worktreeRoot: string;
    skill?: string;
    strict?: boolean;
}
export interface PromoteSkillsResult {
    config: SimConfig;
    report: ToolReport;
    failed: boolean;
    text: string;
    json: ToolReportDict;
}
export declare function executePromoteSkills(options: ExecutePromoteSkillsOptions): Promise<PromoteSkillsResult>;
