import { VERSION } from "../config/constants.js";
import { isPlainObject } from "../core/utils.js";
import { executeSimTool } from "./execute.js";
import { SIM_TOOL_DEFINITIONS, TOOL_BY_NAME } from "./schemas.js";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

function rpcOk(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function rpcErr(id: string | number | null, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export async function handleJsonRpcMessage(msg: unknown): Promise<JsonRpcResponse | null> {
  if (!isPlainObject(msg)) {
    return rpcErr(null, -32600, "Invalid Request");
  }
  const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;
  const id = hasId ? (msg.id as string | number | null) : null;
  const method = msg.method;

  if (typeof method !== "string" || !method) {
    return hasId ? rpcErr(id, -32600, "Invalid Request: missing method") : null;
  }

  // Notifications have no id and MUST NOT receive a JSON-RPC response.
  if (!hasId) {
    return null;
  }

  const params = isPlainObject(msg.params) ? msg.params : {};

  switch (method) {
    case "initialize": {
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
        ? requested
        : SUPPORTED_PROTOCOL_VERSIONS[0];
      return rpcOk(id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: {
          name: "sim-harness",
          version: VERSION,
        },
      });
    }

    case "ping": {
      return rpcOk(id, {});
    }

    case "tools/list": {
      return rpcOk(id, {
        tools: SIM_TOOL_DEFINITIONS,
      });
    }

    case "tools/call": {
      const toolName = params.name;
      if (typeof toolName !== "string" || !TOOL_BY_NAME.has(toolName)) {
        return rpcErr(id, -32602, `Unknown tool: ${String(toolName)}`);
      }
      const result = await executeSimTool(toolName, params.arguments ?? {});
      const payload: { content: Array<{ type: "text"; text: string }>; isError?: boolean } = {
        content: [{ type: "text", text: result.text }],
      };
      if (result.isError) {
        payload.isError = true;
      }
      return rpcOk(id, payload);
    }

    default: {
      return rpcErr(id, -32601, `Method not found: ${method}`);
    }
  }
}

export function startStdioServer(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): void {
  let buffer = "";
  let queue: Promise<void> = Promise.resolve();

  const processLine = (rawLine: string): void => {
    const line = rawLine.replace(/\r$/, "").trim();
    if (!line) return;
    queue = queue.then(async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        output.write(JSON.stringify(rpcErr(null, -32700, "Parse error")) + "\n");
        return;
      }
      try {
        const res = await handleJsonRpcMessage(parsed);
        if (res !== null) {
          output.write(JSON.stringify(res) + "\n");
        }
      } catch (err) {
        const fallbackId =
          isPlainObject(parsed) && Object.prototype.hasOwnProperty.call(parsed, "id")
            ? (parsed.id as string | number | null)
            : null;
        output.write(
          JSON.stringify(rpcErr(fallbackId, -32603, err instanceof Error ? err.message : String(err))) + "\n",
        );
      }
    });
  };

  output.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code !== "EPIPE") {
      throw err;
    }
  });

  input.setEncoding("utf8");
  input.on("data", (chunk: string) => {
    buffer += chunk;
    let idx: number;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      processLine(line);
    }
  });
  input.on("end", () => {
    if (buffer.trim()) {
      processLine(buffer);
      buffer = "";
    }
  });
}
