import type { UsageChannel } from "../usage/types.js";
export interface SimToolResult {
    text: string;
    isError?: boolean;
}
export declare function executeSimTool(toolName: string, rawArgs: unknown, opts?: {
    defaultCwd?: string;
    channel?: UsageChannel;
}): Promise<SimToolResult>;
