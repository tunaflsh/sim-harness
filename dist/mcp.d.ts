#!/usr/bin/env node
export declare const SIM_TOOL_NAMES: readonly ["summary", "show", "find", "check_tools", "queue", "promote", "log", "archive", "consolidate", "init"];
export type SimToolName = (typeof SIM_TOOL_NAMES)[number];
export declare const READ_ONLY_SIM_TOOLS: ReadonlySet<SimToolName>;
export interface McpToolInputSchema {
    type: "object";
    additionalProperties: false;
    properties: Record<string, Record<string, unknown>>;
    required: string[];
}
export interface McpToolDefinition {
    name: SimToolName;
    description: string;
    inputSchema: McpToolInputSchema;
}
export declare const SIM_TOOL_DEFINITIONS: readonly McpToolDefinition[];
export interface SimToolResult {
    text: string;
    isError?: boolean;
}
export declare function executeSimTool(toolName: string, rawArgs: unknown, opts?: {
    env?: NodeJS.ProcessEnv;
    defaultCwd?: string;
}): Promise<SimToolResult>;
export interface JsonRpcResponse {
    jsonrpc: "2.0";
    id: string | number | null;
    result?: unknown;
    error?: {
        code: number;
        message: string;
    };
}
export declare function handleJsonRpcMessage(msg: unknown): Promise<JsonRpcResponse | null>;
export declare function startStdioServer(input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream): void;
