export interface SimToolResult {
    text: string;
    isError?: boolean;
}
export declare function executeSimTool(toolName: string, rawArgs: unknown, opts?: {
    env?: NodeJS.ProcessEnv;
    defaultCwd?: string;
}): Promise<SimToolResult>;
