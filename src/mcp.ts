#!/usr/bin/env node
import { isDirectMain } from "./core/utils.js";
import { startStdioServer } from "./mcp/server.js";

export {
  READ_ONLY_SIM_TOOLS,
  SIM_TOOL_DEFINITIONS,
  SIM_TOOL_NAMES,
  type McpToolDefinition,
  type McpToolInputSchema,
  type SimToolName,
} from "./mcp/schemas.js";
export { executeSimTool, type SimToolResult } from "./mcp/execute.js";
export { handleJsonRpcMessage, startStdioServer, type JsonRpcResponse } from "./mcp/server.js";

if (isDirectMain(import.meta.url)) {
  startStdioServer();
}
