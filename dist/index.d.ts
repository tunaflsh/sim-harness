import { SIM_TOOL_INPUT_SCHEMA } from "./mcp.js";
export * from "./config.js";
export * from "./ledger.js";
export * from "./sync.js";
export * from "./tool-gate.js";
export { runCli, type CliIO } from "./cli.js";
export { executeSimTool, handleJsonRpcMessage, SIM_ACTIONS, SIM_TOOL_DEFINITION, SIM_TOOL_DESCRIPTION, SIM_TOOL_INPUT_SCHEMA, SIM_TOOL_NAME, startStdioServer, type JsonRpcResponse, type SimAction, type SimToolResult, } from "./mcp.js";
/**
 * Cordis / DSH plugin metadata and entry point (zero runtime dependencies).
 */
export declare const name = "sim-harness";
export declare const inject: {
    readonly optional: readonly ["skills", "tools", "commands", "mcp"];
};
export declare function packageRoot(): string;
export declare function skillsRoot(): string;
export declare function mcpServerPath(): string;
export interface McpServerConfig {
    serverName: string;
    transport: "stdio";
    command: string;
    args: string[];
}
export declare function mcpServerConfig(): McpServerConfig;
/**
 * Shell-like argument tokenizer supporting single/double quotes and backslash
 * escapes for interactive `/sim <args>` slash commands.
 */
export declare function tokenizeArgs(input: string): string[];
export interface DshCommandResult {
    kind: "success" | "error";
    text: string;
}
export interface DshCommandContext {
    rawInput?: string;
    args?: string[];
    cwd?: string;
    agent?: {
        cwd?: string;
    };
    signal?: AbortSignal;
}
export interface DshCommandDefinition {
    name: string;
    description: string;
    input?: {
        hint?: string;
        attachments?: boolean;
    };
    recordInput?: boolean;
    handler: (ctxOrArgv: DshCommandContext | string[], session?: {
        cwd?: string;
    }) => Promise<DshCommandResult>;
}
export interface DshToolParameter {
    type: string;
    required?: boolean;
    description?: string;
    enum?: readonly string[];
    items?: Record<string, unknown>;
    properties?: Record<string, unknown>;
    additionalProperties?: Record<string, unknown> | boolean;
}
export interface DshToolDefinition {
    name: string;
    description: string;
    inputSchema: typeof SIM_TOOL_INPUT_SCHEMA;
    parameters: Record<string, DshToolParameter>;
    output: {
        schema: {
            type: "string";
        };
        render: (_args: unknown, value: unknown) => Array<{
            type: "text";
            text: string;
        }>;
    };
    execute: (args: Record<string, unknown>, exec?: {
        cwd?: string;
        agent?: {
            cwd?: string;
        };
        signal?: AbortSignal;
    }) => Promise<string>;
}
interface CordisLikeContext {
    get?: (key: string) => unknown;
    skills?: {
        addDir?: (dir: string) => unknown;
        addDirectory?: (dir: string) => unknown;
        register?: (entry: {
            name: string;
            path: string;
        }) => unknown;
    };
    tools?: {
        register?: (tool: DshToolDefinition) => unknown;
    };
    commands?: {
        register?: (command: DshCommandDefinition) => unknown;
    };
    mcp?: {
        register?: (server: McpServerConfig) => unknown;
        addServer?: (server: McpServerConfig) => unknown;
    };
}
export declare function createDshSimTool(): DshToolDefinition;
export declare function createDshSimCommand(): DshCommandDefinition;
export declare function apply(ctx: CordisLikeContext | undefined): void;
