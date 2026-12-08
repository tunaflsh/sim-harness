import { type McpToolDefinition } from "./mcp.js";
export * from "./config.js";
export * from "./ledger.js";
export * from "./queue.js";
export * from "./sync.js";
export * from "./tool-gate.js";
export { runCli, type CliIO } from "./cli.js";
export { executeSimTool, handleJsonRpcMessage, READ_ONLY_SIM_TOOLS, SIM_TOOL_DEFINITIONS, SIM_TOOL_NAMES, startStdioServer, type JsonRpcResponse, type McpToolDefinition, type McpToolInputSchema, type SimToolName, type SimToolResult, } from "./mcp.js";
/**
 * Cordis / DSH plugin metadata and entry point (zero runtime dependencies).
 */
export declare const name = "sim-harness";
export declare const inject: readonly ["skills", "tools"];
export declare const BUNDLED_SKILL_RANK = 600;
export declare function packageRoot(): string;
export declare function skillsRoot(): string;
export declare function mcpServerPath(): string;
export interface DshSkillInvocation {
    modelInvocable: boolean;
    userInvocable: boolean;
}
export interface DshSkillResourceBase {
    kind: "directory";
    path: string;
}
export interface DshSkillCandidate {
    name: string;
    description: string;
    invocation: DshSkillInvocation;
    provider: string;
    source: string;
    resourceBase: DshSkillResourceBase;
    path: string;
    rank: number;
    locator: string;
}
export interface DshSkillDefinition extends Omit<DshSkillCandidate, "rank" | "locator"> {
    content: string;
}
export interface DshSkillProvider {
    name: string;
    list: () => Promise<DshSkillCandidate[]>;
    get: (candidate: DshSkillCandidate) => Promise<DshSkillDefinition | undefined>;
}
export interface DshJsonSchema {
    type?: string;
    description?: string;
    enum?: readonly unknown[];
    const?: unknown;
    items?: DshJsonSchema;
    properties?: Record<string, DshJsonSchema>;
    required?: string[];
    additionalProperties?: boolean;
}
export interface DshToolExecution {
    callId?: string;
    name?: string;
    arguments?: unknown;
    agent?: {
        session?: unknown;
    };
    signal?: AbortSignal;
}
export interface DshToolDefinition {
    name: string;
    description: string;
    parameters: DshJsonSchema;
    output: {
        schema: DshJsonSchema;
        render: (_args: unknown, value: unknown) => Array<{
            type: "text";
            text: string;
        }>;
    };
    isConcurrencySafe: (args: unknown) => boolean;
    execute: (args: Record<string, unknown>, exec?: DshToolExecution) => Promise<string>;
}
export interface DshContext {
    get?: (key: string) => unknown;
    skills?: {
        registerProvider?: (factory: () => DshSkillProvider) => unknown;
    };
    tools?: {
        register?: (tool: DshToolDefinition) => unknown;
    };
}
export declare const DSH_TOOL_PREFIX = "sim_";
/**
 * Create the DSH SkillProvider serving the bundled `/sim` skill from `skills/sim/SKILL.md`.
 */
export declare function createDshSkillProvider(): DshSkillProvider;
/**
 * Convert an MCP tool definition's inputSchema to the raw JSON Schema subset enforced by
 * `@deepseek-ai/dsh-tools` (notably boolean `additionalProperties` and optional `cwd`).
 */
export declare function buildDshToolParameters(def: McpToolDefinition): DshJsonSchema;
export declare function createDshSimTools(ctx?: DshContext): DshToolDefinition[];
export declare function apply(ctx: DshContext | undefined): void;
