import * as assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import { executeSimTool, type JsonRpcResponse } from "../src/mcp.js";
import { MCP_DIST, REPO } from "./helpers.js";

export class McpStdioClient {
  private child: ChildProcessWithoutNullStreams;
  private buffer = "";
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: JsonRpcResponse) => void; reject: (e: Error) => void }>();
  private parseErrors: JsonRpcResponse[] = [];
  stderr = "";

  constructor(cwd = REPO) {
    this.child = spawn(process.execPath, [MCP_DIST], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      this.stderr += chunk;
    });
    this.child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      let idx: number;
      while ((idx = this.buffer.indexOf("\n")) !== -1) {
        const line = this.buffer.slice(0, idx).replace(/\r$/, "");
        this.buffer = this.buffer.slice(idx + 1);
        if (!line.trim()) continue;
        let msg: JsonRpcResponse;
        try {
          msg = JSON.parse(line) as JsonRpcResponse;
        } catch (err) {
          const parseFailure = new Error(
            `MCP server emitted non-JSON line: ${line.slice(0, 200)} (${(err as Error).message})`,
          );
          for (const [, waiter] of this.pending) {
            waiter.reject(parseFailure);
          }
          this.pending.clear();
          continue;
        }
        if (msg.id === null) {
          this.parseErrors.push(msg);
          continue;
        }
        const waiter = this.pending.get(Number(msg.id));
        if (waiter) {
          this.pending.delete(Number(msg.id));
          waiter.resolve(msg);
        }
      }
    });
    this.child.on("exit", (code) => {
      for (const [, waiter] of this.pending) {
        waiter.reject(new Error(`MCP server exited early (code=${code}); stderr:\n${this.stderr}`));
      }
      this.pending.clear();
    });
  }

  request(method: string, params?: unknown): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const payload = JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) });
      this.child.stdin.write(payload + "\n");
    });
  }

  notify(method: string, params?: unknown): void {
    const payload = JSON.stringify({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });
    this.child.stdin.write(payload + "\n");
  }

  sendRaw(line: string): void {
    this.child.stdin.write(line + "\n");
  }

  async waitForParseError(): Promise<JsonRpcResponse> {
    const deadline = Date.now() + 3000;
    while (this.parseErrors.length === 0) {
      if (Date.now() > deadline) {
        throw new Error("timed out waiting for JSON-RPC parse error response");
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    return this.parseErrors.shift()!;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const res = await this.request("tools/call", { name, arguments: args });
    assert.equal(res.error, undefined, `unexpected JSON-RPC error: ${JSON.stringify(res.error)}`);
    const result = res.result as { content: Array<{ type: string; text: string }>; isError?: boolean };
    assert.ok(Array.isArray(result.content) && result.content.length === 1);
    assert.equal(result.content[0].type, "text");
    return { text: result.content[0].text, isError: Boolean(result.isError) };
  }

  async close(): Promise<void> {
    this.child.stdin.end();
    await new Promise<void>((resolve) => {
      if (this.child.exitCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        this.child.kill("SIGKILL");
        resolve();
      }, 5000);
      this.child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

export async function recordViaClient(
  client: McpStdioClient,
  queueArgs: Record<string, unknown>,
): Promise<{ text: string; isError: boolean }> {
  const q = await client.callTool("record", queueArgs);
  assert.equal(q.isError, false, q.text);
  const match = q.text.match(/Queued (Q\d+)/);
  assert.ok(match, `expected Queued Q# in output, got: ${q.text}`);
  return client.callTool("record", { cwd: queueArgs.cwd, id: match[1], promote: true });
}

export async function recordDirect(
  queueArgs: Record<string, unknown>,
): Promise<{ text: string; isError?: boolean }> {
  const q = await executeSimTool("record", queueArgs);
  assert.equal(Boolean(q.isError), false, q.text);
  const match = q.text.match(/Queued (Q\d+)/);
  assert.ok(match, `expected Queued Q# in output, got: ${q.text}`);
  return executeSimTool("record", { cwd: queueArgs.cwd, id: match[1], promote: true });
}
