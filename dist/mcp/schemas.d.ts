export declare const SIM_TOOL_NAMES: readonly ["summary", "find", "check_tools", "queue", "promote", "propose", "select", "archive", "consolidate", "init"];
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
export declare const TOOL_BY_NAME: ReadonlyMap<string, McpToolDefinition>;
