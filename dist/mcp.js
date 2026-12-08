#!/usr/bin/env node
import { isDirectMain } from "./core/utils.js";
import { startStdioServer } from "./mcp/server.js";
export { READ_ONLY_SIM_TOOLS, SIM_TOOL_DEFINITIONS, SIM_TOOL_NAMES, } from "./mcp/schemas.js";
export { executeSimTool } from "./mcp/execute.js";
export { handleJsonRpcMessage, startStdioServer } from "./mcp/server.js";
if (isDirectMain(import.meta.url)) {
    startStdioServer();
}
