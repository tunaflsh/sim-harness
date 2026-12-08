import * as assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import {
  executeSimTool,
  handleJsonRpcMessage,
  SIM_TOOL_DEFINITIONS,
  SIM_TOOL_NAMES,
  type JsonRpcResponse,
  type McpToolDefinition,
} from "../src/mcp.js";
import {
  CLI_DIST,
  copyToyProject,
  gitAvailable,
  makeSkill,
  makeTempDir,
  makeTool,
  MCP_DIST,
  REPO,
  rmDir,
} from "./helpers.js";

class McpStdioClient {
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
        const msg = JSON.parse(line) as JsonRpcResponse;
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
      this.child.once("exit", () => resolve());
    });
  }
}

async function recordViaClient(
  client: McpStdioClient,
  queueArgs: Record<string, unknown>,
  promoteExtra: Record<string, unknown> = {},
): Promise<{ text: string; isError: boolean }> {
  const q = await client.callTool("queue", queueArgs);
  assert.equal(q.isError, false, q.text);
  const match = q.text.match(/Queued (Q\d+)/);
  assert.ok(match, `expected Queued Q# in output, got: ${q.text}`);
  return client.callTool("promote", { cwd: queueArgs.cwd, id: match[1], ...promoteExtra });
}

async function recordDirect(
  queueArgs: Record<string, unknown>,
  promoteExtra: Record<string, unknown> = {},
): Promise<{ text: string; isError?: boolean }> {
  const q = await executeSimTool("queue", queueArgs);
  assert.equal(Boolean(q.isError), false, q.text);
  const match = q.text.match(/Queued (Q\d+)/);
  assert.ok(match, `expected Queued Q# in output, got: ${q.text}`);
  return executeSimTool("promote", { cwd: queueArgs.cwd, id: match[1], ...promoteExtra });
}

test("stdio MCP server handles initialize, tools/list (8 focused tools), and full workflow via explicit cwd", async (t) => {
  const project = makeTempDir("sim-mcp-");
  t.after(() => rmDir(project));
  copyToyProject(project, true);

  // Spawn server with process cwd = REPO (plugin dir), NOT the target project
  const client = new McpStdioClient(REPO);
  t.after(() => client.close());

  // 1. initialize + notifications/initialized + ping
  const initRpc = await client.request("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "sim-test-client", version: "0.0.1" },
  });
  assert.equal(initRpc.error, undefined);
  const initResult = initRpc.result as {
    protocolVersion: string;
    capabilities: { tools: Record<string, unknown> };
    serverInfo: { name: string; version: string };
  };
  assert.equal(initResult.protocolVersion, "2025-03-26");
  assert.deepEqual(initResult.capabilities, { tools: {} });
  assert.equal(initResult.serverInfo.name, "sim-harness");
  assert.equal(initResult.serverInfo.version, "1.0.0");

  client.notify("notifications/initialized");
  const pingRpc = await client.request("ping");
  assert.deepEqual(pingRpc.result, {});

  // 2. tools/list exposes all 8 focused tools with strict typed schemas & required `cwd`
  const listRpc = await client.request("tools/list");
  assert.equal(listRpc.error, undefined);
  const tools = (listRpc.result as { tools: McpToolDefinition[] }).tools;
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [...SIM_TOOL_NAMES],
  );
  assert.equal(tools.length, 8);
  assert.equal(tools.length, SIM_TOOL_DEFINITIONS.length);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} must forbid additionalProperties`);
    assert.ok(tool.inputSchema.required.includes("cwd"), `${tool.name} must require cwd`);
    assert.ok("cwd" in tool.inputSchema.properties);
    for (const [key, rawProp] of Object.entries(tool.inputSchema.properties)) {
      const prop = rawProp as { type?: string; items?: unknown };
      assert.ok(typeof prop.type === "string" && prop.type.length > 0, `${tool.name}.${key} missing type`);
      if (prop.type === "array") {
        assert.ok(prop.items && typeof prop.items === "object", `${tool.name}.${key} missing items`);
      }
    }
  }

  // 3. init against temp project passed via `cwd` (including flat options + unknown-key rejection)
  const badInitKey = await client.callTool("init", { cwd: project, toolsDir: "scripts" });
  assert.equal(badInitKey.isError, true);
  assert.match(badInitKey.text, /unknown argument\(s\) for tool 'init': toolsDir/);

  const initTool = await client.callTool("init", {
    cwd: project,
    project_name: "demo",
  });
  assert.equal(initTool.isError, false, initTool.text);
  assert.ok(initTool.text.includes("Initialized sim-harness"));
  const cfg = JSON.parse(fs.readFileSync(path.join(project, ".sim", "config.json"), "utf8"));
  assert.equal(cfg.summary_budget_chars, 16000);
  assert.equal(cfg.project, "demo");

  // 4. queue -> promote: falsified defaults reverted=true; reverted=false overrides; partial/fixed default reverted=false
  const l1 = await recordViaClient(client, {
    cwd: project,
    name: "Reflections dark on case_04",
    what: "Flipped projection Y suspecting missing Vulkan viewport Y-flip",
    observed: "Geometry inverted; brightness unchanged",
    verdict: "falsified",
    tags: ["vulkan", "reflections"],
    files: ["src/app.py"],
    evidence: ["captures/a1.png"],
  });
  assert.equal(l1.isError, false, l1.text);
  assert.ok(l1.text.includes("Promoted Q1 -> Created P1: attempt 1 falsified (reverted)"));

  const l2 = await recordViaClient(client, {
    cwd: project,
    id: "P1",
    what: "Added diagnostic counter in reflection shader",
    predicted: "Draw count is zero",
    observed: "Draw count matches ref; kept counter for diagnostics",
    verdict: "falsified",
    reverted: false,
  });
  assert.equal(l2.isError, false, l2.text);
  assert.ok(l2.text.includes("Promoted Q1 -> Updated P1: attempt 2 falsified"));
  assert.equal(l2.text.includes("(reverted)"), false);

  const l3 = await recordViaClient(client, {
    cwd: project,
    id: "P1",
    what: "Switched target to sRGB format",
    observed: "Matches reference",
    verdict: "fixed",
  });
  assert.equal(l3.isError, false, l3.text);
  assert.equal(l3.text.includes("(reverted)"), false);

  // 5. find(id: ...) (JSON + text) verifies reverted flags and optional predicted; rejects combining id with search filters
  const showJson = await client.callTool("find", { cwd: project, id: "P1", json: true });
  assert.equal(showJson.isError, false, showJson.text);
  const p1 = JSON.parse(showJson.text);
  assert.equal(p1.attempts[0].reverted, true);
  assert.equal("predicted" in p1.attempts[0], false);
  assert.equal(p1.attempts[1].reverted, false);
  assert.equal(p1.attempts[1].predicted, "Draw count is zero");
  assert.equal(p1.attempts[2].reverted, false);

  const showText = await client.callTool("find", { cwd: path.join(project, "src"), id: "p1" });
  assert.equal(showText.isError, false, showText.text);
  assert.ok(showText.text.includes("#1 falsified (reverted)"));
  assert.ok(showText.text.includes("#2 falsified —"));
  assert.ok(showText.text.includes("predicted: Draw count is zero"));

  const badFindCombo = await client.callTool("find", { cwd: project, id: "P1", query: "reflection" });
  assert.equal(badFindCombo.isError, true);
  assert.match(badFindCombo.text, /cannot combine 'id' lookup with/);

  // 6. summary (full, tag filtering, and binary 1-line index overflow)
  const summary = await client.callTool("summary", { cwd: project });
  assert.equal(summary.isError, false, summary.text);
  assert.ok(summary.text.includes("How to use these entries:"));
  assert.ok(summary.text.includes("**P1** [vulkan, reflections | 2 falsified, 1 fixed]: Reflections dark on case_04"));
  assert.ok(summary.text.includes("A1 ✗ falsified (reverted): Flipped projection Y"));
  assert.ok(summary.text.includes("A2 ✗ falsified: Added diagnostic counter"));

  const summaryTinyBudget = await client.callTool("summary", { cwd: project, budget: 10 });
  assert.equal(summaryTinyBudget.isError, false, summaryTinyBudget.text);
  assert.ok(summaryTinyBudget.text.includes("### Recorded Problems (index)"));
  assert.equal(summaryTinyBudget.text.includes("  - A1 "), false);
  assert.ok(summaryTinyBudget.text.includes("-> `sim find --id P1`"));

  const summaryAllTags = await client.callTool("summary", { cwd: project, tags: ["vulkan", "reflections"] });
  assert.equal(summaryAllTags.isError, false, summaryAllTags.text);
  assert.ok(summaryAllTags.text.includes("Reflections dark"));

  const summaryMissingOneTag = await client.callTool("summary", { cwd: project, tags: ["vulkan", "nonexistent"] });
  assert.equal(summaryMissingOneTag.isError, false, summaryMissingOneTag.text);
  assert.equal(summaryMissingOneTag.text.includes("Reflections dark"), false);

  // 7. archive -> blocked promote -> reopen -> archive -> archive(archived: false)
  const arch = await client.callTool("archive", { cwd: project, id: "P1" });
  assert.equal(arch.isError, false, arch.text);
  assert.ok(arch.text.includes("P1: archived"));

  const qReopen = await client.callTool("queue", {
    cwd: project,
    id: "P1",
    what: "Retested after refactor",
    observed: "Dark again",
    verdict: "regressed",
    reverted: true,
  });
  assert.equal(qReopen.isError, false, qReopen.text);

  const blocked = await client.callTool("promote", { cwd: project, id: "Q1" });
  assert.equal(blocked.isError, true);
  assert.match(blocked.text, /P1 is archived.*--reopen/);

  const reopened = await client.callTool("promote", { cwd: project, id: "Q1", reopen: true });
  assert.equal(reopened.isError, false, reopened.text);
  assert.ok(reopened.text.includes("Promoted Q1 -> Updated P1 (reopened): attempt 4 regressed (reverted)"));

  await client.callTool("archive", { cwd: project, id: "P1" });
  const findHidden = await client.callTool("find", { cwd: project, query: "reflections" });
  assert.equal(findHidden.isError, false);
  assert.equal(findHidden.text, "No matching problems.");

  const findArchived = await client.callTool("find", {
    cwd: project,
    query: "reflections",
    include_archived: true,
  });
  assert.equal(findArchived.isError, false);
  assert.ok(findArchived.text.includes("P1 [archived | vulkan, reflections"));

  const unarch = await client.callTool("archive", { cwd: project, id: "P1", archived: false });
  assert.equal(unarch.isError, false, unarch.text);
  assert.ok(unarch.text.includes("P1: unarchived"));

  // 8. non-destructive consolidate, multi-ID find, & historical timestamp
  await recordViaClient(client, {
    cwd: project,
    name: "Duplicate reflection issue",
    what: "Tried disabling mipmaps",
    observed: "No effect",
    verdict: "falsified",
  });

  const multiShowText = await client.callTool("find", { cwd: project, id: "P2,P1" });
  assert.equal(multiShowText.isError, false, multiShowText.text);
  assert.ok(multiShowText.text.startsWith("P2 Duplicate reflection issue\n"));
  assert.ok(multiShowText.text.includes("\n\nP1 Reflections dark on case_04\n"));

  const multiShowJson = await client.callTool("find", { cwd: project, id: "P1, P2", json: true });
  assert.equal(multiShowJson.isError, false, multiShowJson.text);
  const multiArr = JSON.parse(multiShowJson.text);
  assert.equal(Array.isArray(multiArr), true);
  assert.deepEqual(
    multiArr.map((x: { id: string }) => x.id),
    ["P1", "P2"],
  );

  const emptyShow = await client.callTool("find", { cwd: project, id: " , " });
  assert.equal(emptyShow.isError, true);

  const consolidated = await client.callTool("consolidate", {
    cwd: project,
    sources: ["P1", "P2"],
    name: "Vulkan reflection targets default to UNORM",
    tags: ["gamma"],
  });
  assert.equal(consolidated.isError, false, consolidated.text);
  assert.ok(consolidated.text.includes("Consolidated P1, P2 -> P3 (5 attempts); archived P1, P2"));

  // Originals remain intact and archived with superseded_by; P3 shows supersedes
  const lineageShow = await client.callTool("find", { cwd: project, id: "P3,P2" });
  assert.equal(lineageShow.isError, false, lineageShow.text);
  assert.ok(lineageShow.text.startsWith("P3 Vulkan reflection targets default to UNORM\nsupersedes: P1, P2\n"));
  assert.ok(lineageShow.text.includes("\n\nP2 [archived -> P3] Duplicate reflection issue\nsuperseded by: P3\n"));

  const historical = await recordViaClient(client, {
    cwd: project,
    name: "Historical timeout bug",
    what: "Fixed timeout",
    observed: "No flakes",
    verdict: "fixed",
    timestamp: "2025-05-01T12:00:00Z",
  });
  assert.equal(historical.isError, false, historical.text);
  const showHist = await client.callTool("find", { cwd: project, id: "P4", json: true });
  assert.equal(JSON.parse(showHist.text).attempts[0].timestamp, "2025-05-01T12:00:00Z");

  // 9. check_tools (failing -> documented -> passing; summary omits tools) & re-init sync
  makeTool(project, "inspect.sh", "#!/bin/sh\necho ok\n");
  const badTools = await client.callTool("check_tools", { cwd: project });
  assert.equal(badTools.isError, true);
  assert.ok(badTools.text.includes("[FAIL] tools/inspect.sh: missing .agents/skills/inspect/SKILL.md"));
  const sumUndoc = await client.callTool("summary", { cwd: project });
  assert.equal(sumUndoc.isError, false, sumUndoc.text);
  assert.equal(sumUndoc.text.includes("UNDOCUMENTED"), false);
  assert.equal(sumUndoc.text.includes("tools/inspect.sh"), false);

  makeSkill(project, "inspect", "Inspect build state");
  const goodTools = await client.callTool("check_tools", { cwd: project });
  assert.equal(goodTools.isError, false, goodTools.text);
  assert.ok(goodTools.text.includes("OK: 1 tool(s) documented in tools/."));
  const sumDoc = await client.callTool("summary", { cwd: project });
  assert.equal(sumDoc.isError, false, sumDoc.text);
  assert.equal(sumDoc.text.includes("tools/inspect.sh"), false);

  const resynced = await client.callTool("init", { cwd: project });
  assert.equal(resynced.isError, false, resynced.text);
  assert.ok(resynced.text.includes("sync:   AGENTS.md (unchanged)"));

  // 10. init with install_git_hook: true embeds bundled dist/cli.js fallback and enforces on git commit
  if (gitAvailable()) {
    const hookRes = await client.callTool("init", { cwd: project, install_git_hook: true });
    assert.equal(hookRes.isError, false, hookRes.text);
    assert.ok(hookRes.text.includes("pre-commit hook:"));

    const hookPath = path.join(project, ".git", "hooks", "pre-commit");
    const hookBody = fs.readFileSync(hookPath, "utf8");
    assert.ok(hookBody.includes(CLI_DIST), `pre-commit hook must embed bundled dist/cli.js fallback (${CLI_DIST})`);

    makeTool(project, "undoc-hook.sh", "#!/bin/sh\necho hi\n");
    spawnSync("git", ["add", "tools/undoc-hook.sh"], { cwd: project, encoding: "utf8" });
    const cleanPath = `${path.dirname(process.execPath)}:/usr/bin:/bin`;
    const commitBlocked = spawnSync("git", ["commit", "-m", "should fail via fallback dist/cli.js"], {
      cwd: project,
      env: { ...process.env, PATH: cleanPath, SIM_CLI_PATH: "" },
      encoding: "utf8",
    });
    assert.notEqual(commitBlocked.status, 0, "hook must block undocumented staged tool via embedded dist/cli.js");
    assert.match(commitBlocked.stdout + commitBlocked.stderr, /\[FAIL\] tools\/undoc-hook\.sh: missing/);
  }

  // 11. JSON-RPC error paths (including removed log / show tools)
  const unknownMethod = await client.request("nonexistent/method");
  assert.equal(unknownMethod.error?.code, -32601);

  for (const removedName of ["sim", "log", "show"]) {
    const unknownTool = await client.request("tools/call", { name: removedName, arguments: {} });
    assert.equal(unknownTool.error?.code, -32602);
  }

  client.sendRaw("{not valid json");
  const parseErr = await client.waitForParseError();
  assert.equal(parseErr.error?.code, -32700);
  assert.equal(client.stderr, "");
});

test("stdio MCP server requires cwd, supports queue/promote/dismiss, staged check_tools, and coordinates parallel writers", async (t) => {
  const project = makeTempDir("sim-mcp-edge-");
  t.after(() => rmDir(project));
  copyToyProject(project, true);

  const c1 = new McpStdioClient(project);
  const c2 = new McpStdioClient(REPO);
  t.after(async () => {
    await Promise.all([c1.close(), c2.close()]);
  });

  // MCP enforces cwd deterministically when omitted or blank
  const missingCwd = await c1.callTool("summary", {});
  assert.equal(missingCwd.isError, true);
  assert.match(missingCwd.text, /'cwd' is required/);
  const blankCwd = await c1.callTool("init", { cwd: "   " });
  assert.equal(blankCwd.isError, true);
  assert.match(blankCwd.text, /'cwd' is required/);

  // Uninitialized summary returns isError: true
  const uninit = await c1.callTool("summary", { cwd: project });
  assert.equal(uninit.isError, true);
  assert.match(uninit.text, /run 'init' first/);

  // Init with explicit cwd
  const initRes = await c1.callTool("init", { cwd: project });
  assert.equal(initRes.isError, false, initRes.text);

  // Host-injected defaultCwd (used by in-process hosts like DSH) allows omitting cwd
  const hostFallback = await executeSimTool("summary", {}, { defaultCwd: project });
  assert.equal(Boolean(hostFallback.isError), false, hostFallback.text);

  // Parallel queue + parallel promote from two independent MCP server processes coordinate via .sim/.lock
  const queuedWrites = await Promise.all([
    c1.callTool("queue", { cwd: project, name: "Concurrent A", what: "A1", observed: "O1", verdict: "falsified" }),
    c2.callTool("queue", { cwd: project, name: "Concurrent B", what: "B1", observed: "O2", verdict: "partial" }),
    c1.callTool("queue", { cwd: project, name: "Concurrent C", what: "C1", observed: "O3", verdict: "fixed" }),
    c2.callTool("queue", { cwd: project, name: "Concurrent D", what: "D1", observed: "O4", verdict: "regressed" }),
  ]);
  const qids = queuedWrites.map((w) => {
    assert.equal(w.isError, false, w.text);
    const m = w.text.match(/Queued (Q\d+)/);
    assert.ok(m, w.text);
    return m[1];
  });
  assert.equal(new Set(qids).size, 4);
  const promotedWrites = await Promise.all(
    qids.map((qid, i) => (i % 2 === 0 ? c1 : c2).callTool("promote", { cwd: project, id: qid })),
  );
  for (const pRes of promotedWrites) {
    assert.equal(pRes.isError, false, pRes.text);
  }
  const summary = await c1.callTool("summary", { cwd: project });
  assert.equal(summary.isError, false);
  for (const label of ["Concurrent A", "Concurrent B", "Concurrent C", "Concurrent D"]) {
    assert.ok(summary.text.includes(label), `missing ${label} in summary`);
  }

  // Queue candidate attempts (one awaiting feedback, one pre-tested by worker) -> find(id) -> promote / dismiss
  const q1 = await c1.callTool("queue", {
    cwd: project,
    name: "Delayed feedback experiment",
    what: "Tweaked shader pipeline layout",
    predicted: "Fixes dark specular on hardware",
    files: ["src/app.py"],
  });
  assert.equal(q1.isError, false, q1.text);
  assert.ok(q1.text.includes("Queued Q1 (new: Delayed feedback experiment | awaiting feedback)"));

  const q2 = await c2.callTool("queue", {
    cwd: project,
    id: "P1",
    what: "Low-signal scratch attempt",
    observed: "Turned out unrelated",
    verdict: "falsified",
  });
  assert.equal(q2.isError, false, q2.text);
  assert.ok(q2.text.includes("Queued Q2 (-> P1 | falsified)"));

  // Default summary hides unaccepted queue from workers; find search also excludes unaccepted queue
  const sumDefault = await c1.callTool("summary", { cwd: project });
  assert.equal(sumDefault.isError, false, sumDefault.text);
  assert.equal(sumDefault.text.includes("### Pending Queue"), false);
  assert.equal(sumDefault.text.includes("Q1"), false);
  assert.equal(sumDefault.text.includes("Delayed feedback experiment"), false);

  const findQueuedQuery = await c1.callTool("find", { cwd: project, query: "Delayed" });
  assert.equal(findQueuedQuery.isError, false, findQueuedQuery.text);
  assert.equal(findQueuedQuery.text, "No matching problems.");

  // Coordinator summary(include_queue: true) shows pending queue; find(id: "Q1") inspects details
  const sumWithQueue = await c1.callTool("summary", { cwd: project, include_queue: true });
  assert.ok(sumWithQueue.text.includes("### Pending Queue"));
  assert.ok(sumWithQueue.text.includes("**Q1** [new: Delayed feedback experiment | awaiting feedback]"));
  assert.ok(sumWithQueue.text.includes("**Q2** [-> P1 | ✗ falsified]"));

  const showQ1 = await c1.callTool("find", { cwd: project, id: "Q1" });
  assert.equal(showQ1.isError, false, showQ1.text);
  assert.ok(showQ1.text.includes("Q1 [queued | awaiting feedback] Delayed feedback experiment"));
  assert.ok(showQ1.text.includes("predicted: Fixes dark specular on hardware"));

  // Promoting Q1 without observed/verdict fails cleanly; providing them promotes Q1 into P5
  const promoteIncomplete = await c1.callTool("promote", { cwd: project, id: "Q1" });
  assert.equal(promoteIncomplete.isError, true);
  assert.match(promoteIncomplete.text, /'observed' is required to promote Q1/);

  const promoteQ1 = await c1.callTool("promote", {
    cwd: project,
    id: "Q1",
    observed: "Verified on Linux RTX hardware",
    verdict: "fixed",
  });
  assert.equal(promoteQ1.isError, false, promoteQ1.text);
  assert.ok(promoteQ1.text.includes("Promoted Q1 -> Created P5: attempt 1 fixed"));

  // Dismissing Q2 removes it cleanly without touching ledger.json, and deletes empty .sim/queue.json
  const dismissQ2 = await c1.callTool("promote", { cwd: project, id: "Q2", dismiss: true });
  assert.equal(dismissQ2.isError, false, dismissQ2.text);
  assert.equal(dismissQ2.text, "Dismissed Q2");
  assert.equal(fs.existsSync(path.join(project, ".sim", "queue.json")), false);

  // Staged check_tools ignores unstaged WIP tool; unified promote(skills: true) promotes finalized draft
  if (gitAvailable()) {
    makeTool(project, "unstaged-wip.sh", "#!/bin/sh\necho wip\n");
    const stagedClean = await c1.callTool("check_tools", { cwd: project, staged: true, strict: true, json: true });
    assert.equal(stagedClean.isError, false, stagedClean.text);
    const parsed = JSON.parse(stagedClean.text);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.staged, true);

    // check_tools is strictly read-only and rejects promote argument
    const badPromoteOnCheck = await c1.callTool("check_tools", { cwd: project, promote: true });
    assert.equal(badPromoteOnCheck.isError, true);
    assert.match(badPromoteOnCheck.text, /unknown argument\(s\) for tool 'check_tools': promote/);

    const draftsDir = path.join(project, ".sim", "skill-drafts");
    fs.mkdirSync(draftsDir, { recursive: true });
    fs.writeFileSync(
      path.join(draftsDir, "unstaged-wip.md"),
      "---\nname: unstaged-wip\ndescription: Run WIP helper\n---\n\n# unstaged-wip\n",
      "utf8",
    );
    const promoted = await c1.callTool("promote", { cwd: project, skills: true, json: true });
    assert.equal(promoted.isError, false, promoted.text);
    const promoData = JSON.parse(promoted.text);
    assert.equal(promoData.ok, true);
    assert.equal(promoData.promoted.length, 1);
    assert.equal(fs.existsSync(path.join(project, ".agents", "skills", "unstaged-wip", "SKILL.md")), true);
    assert.equal(fs.existsSync(path.join(draftsDir, "unstaged-wip.md")), false);
  }
});

test("MCP server input validation, protocol fallback, split >64KB UTF-8 EOF, and plugin paths with spaces", async (t) => {
  const project = makeTempDir("sim-mcp-adv-");
  t.after(() => rmDir(project));
  copyToyProject(project, true);

  // initialize falls back to latest supported protocolVersion (2025-06-18) on unknown version
  const initFallback = await handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2099-01-01" },
  });
  assert.equal((initFallback?.result as { protocolVersion: string }).protocolVersion, "2025-06-18");

  await executeSimTool("init", { cwd: project });

  // Malformed types return isError: true cleanly
  const badFiles = await executeSimTool("queue", {
    cwd: project,
    name: "Bad files",
    what: "w",
    observed: "o",
    verdict: "falsified",
    files: [123],
  });
  assert.equal(badFiles.isError, true);
  assert.match(badFiles.text, /'files' must be a list of strings/);

  const badBudget = await executeSimTool("summary", { cwd: project, budget: 0 });
  assert.equal(badBudget.isError, true);

  // Blank optional id: "" alongside name does not collide; find does not mutate caller's verdicts array
  const blankIdPromo = await recordDirect({
    cwd: project,
    id: "",
    name: "Blank id test",
    what: "Tested blank id",
    observed: "Worked",
    verdict: "fixed",
  });
  assert.equal(Boolean(blankIdPromo.isError), false, blankIdPromo.text);

  const verdictsArr = ["fixed"];
  const findRes = await executeSimTool("find", { cwd: project, verdicts: verdictsArr });
  assert.equal(Boolean(findRes.isError), false, findRes.text);
  assert.deepEqual(verdictsArr, ["fixed"]);

  // Large >64KB UTF-8 payload split mid-character across stdin chunks + EOF without trailing newline
  const bigWhat = "测试🚀".repeat(12000);
  const child = spawn(process.execPath, [MCP_DIST], { cwd: REPO, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d: string) => (out += d));
  child.stderr.on("data", (d: string) => (err += d));
  const rawPayload = Buffer.from(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 42,
      method: "tools/call",
      params: {
        name: "queue",
        arguments: {
          cwd: project,
          name: "Large UTF-8 chunk test",
          what: bigWhat,
          observed: "Handled cleanly",
          verdict: "partial",
        },
      },
    }),
    "utf8",
  );
  child.stdin.write(rawPayload.subarray(0, 10001));
  child.stdin.write(rawPayload.subarray(10001));
  child.stdin.end();
  const exitCode = await new Promise<number | null>((resolve) => child.on("close", resolve));
  assert.equal(exitCode, 0, err);
  assert.equal(err, "");
  const bigResp = JSON.parse(out.trim()) as JsonRpcResponse;
  assert.equal(bigResp.id, 42);
  assert.ok(((bigResp.result as { content: Array<{ text: string }> }).content[0].text).includes("Queued Q1"));
  const bigPromo = await executeSimTool("promote", { cwd: project, id: "Q1" });
  assert.equal(Boolean(bigPromo.isError), false, bigPromo.text);
  assert.ok(bigPromo.text.includes("Created P2"));

  // Plugin copied into directory with spaces & single quote: init(install_git_hook: true) embeds working dist/cli.js fallback
  if (gitAvailable()) {
    const pluginParent = makeTempDir("sim-plugin-");
    t.after(() => rmDir(pluginParent));
    const quotedPluginDir = path.join(pluginParent, "my 'sim' plugin");
    fs.mkdirSync(quotedPluginDir, { recursive: true });
    fs.cpSync(path.join(REPO, "dist"), path.join(quotedPluginDir, "dist"), { recursive: true });
    fs.copyFileSync(path.join(REPO, "package.json"), path.join(quotedPluginDir, "package.json"));

    const mcpEntry = path.join(quotedPluginDir, "dist", "mcp.js");
    const hookChild = spawn(process.execPath, [mcpEntry], { cwd: project, stdio: ["pipe", "pipe", "pipe"] });
    let hookOut = "";
    hookChild.stdout.setEncoding("utf8");
    hookChild.stdout.on("data", (d: string) => (hookOut += d));
    hookChild.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "init", arguments: { cwd: project, install_git_hook: true } },
      }) + "\n",
    );
    hookChild.stdin.end();
    const hookExit = await new Promise<number | null>((resolve) => hookChild.on("close", resolve));
    assert.equal(hookExit, 0);
    assert.ok(hookOut.includes("pre-commit hook:"));

    makeTool(project, "quoted-path-tool.sh", "#!/bin/sh\necho hi\n");
    spawnSync("git", ["add", "tools/quoted-path-tool.sh"], { cwd: project, encoding: "utf8" });
    const cleanPath = `${path.dirname(process.execPath)}:/usr/bin:/bin`;
    const blocked = spawnSync("git", ["commit", "-m", "should fail from quoted plugin path"], {
      cwd: project,
      env: { ...process.env, PATH: cleanPath, SIM_CLI_PATH: "" },
      encoding: "utf8",
    });
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stdout + blocked.stderr, /\[FAIL\] tools\/quoted-path-tool\.sh: missing/);
  }
});

test("MCP init flat options cover all keys and strict key validation rejects unknown arguments across tools", async (t) => {
  const project = makeTempDir("sim-mcp-init-keys-");
  t.after(() => rmDir(project));
  copyToyProject(project, true);

  // Unknown keys on init rejected
  for (const val of [123, undefined, null]) {
    const res = await executeSimTool("init", { cwd: project, bogus_key: val });
    assert.equal(res.isError, true);
    assert.match(res.text, /unknown argument\(s\) for tool 'init': bogus_key/);
  }

  // Non-string object entries in sync_targets are rejected
  const objTargets = await executeSimTool("init", {
    cwd: project,
    sync_targets: [{ path: "AGENTS.md", mode: "fenced" }],
  });
  assert.equal(objTargets.isError, true);
  assert.match(objTargets.text, /relative file path strings/);

  // All flat init options applied accurately
  const initAll = await executeSimTool("init", {
    cwd: project,
    project_name: "custom-proj",
    tools_dir: "scripts",
    skills_dir: "docs/skills",
    tool_gate_mode: "warn",
    tools_ignore: ["common_*", "*.tmp"],
    summary_budget_chars: 8192,
    vcs_mode: "local",
    sync_targets: ["AGENTS.md", "CLAUDE.md"],
    force: false,
  });
  assert.equal(Boolean(initAll.isError), false, initAll.text);
  const cfg1 = JSON.parse(fs.readFileSync(path.join(project, ".sim", "config.json"), "utf8"));
  assert.equal(cfg1.project, "custom-proj");
  assert.equal(cfg1.tools_dir, "scripts");
  assert.equal(cfg1.skills_dir, "docs/skills");
  assert.equal(cfg1.tool_gate_mode, "warn");
  assert.deepEqual(cfg1.tools_ignore, ["common_*", "*.tmp"]);
  assert.equal(cfg1.summary_budget_chars, 8192);
  assert.equal(cfg1.vcs_mode, "local");
  assert.deepEqual(cfg1.sync_targets, ["AGENTS.md", "CLAUDE.md"]);

  // Record an entry, then re-init with force: true resets config to defaults while keeping ledger
  await recordDirect({
    cwd: project,
    name: "Survives force reinit",
    what: "Tested reset",
    observed: "Kept ledger",
    verdict: "fixed",
  });
  const forced = await executeSimTool("init", {
    cwd: project,
    force: true,
    project_name: "reset-proj",
  });
  assert.equal(Boolean(forced.isError), false, forced.text);
  assert.ok(forced.text.includes("kept existing"));
  const cfg2 = JSON.parse(fs.readFileSync(path.join(project, ".sim", "config.json"), "utf8"));
  assert.equal(cfg2.project, "reset-proj");
  assert.equal(cfg2.tools_dir, "tools");
  assert.deepEqual(cfg2.tools_ignore, []);
  assert.equal(cfg2.summary_budget_chars, 16000);
  assert.equal(cfg2.vcs_mode, "tracked");

  // Unknown arguments rejected on every tool
  const unknownCheck = await executeSimTool("check_tools", { cwd: project, bogus: true });
  assert.equal(unknownCheck.isError, true);
  assert.match(unknownCheck.text, /unknown argument\(s\) for tool 'check_tools': bogus/);

  const unknownSummary = await executeSimTool("summary", { cwd: project, query: "wrong-tool-key" });
  assert.equal(unknownSummary.isError, true);
  assert.match(unknownSummary.text, /unknown argument\(s\) for tool 'summary': query/);

  const unknownToolName = await executeSimTool("nonexistent", { cwd: project });
  assert.equal(unknownToolName.isError, true);
  assert.match(unknownToolName.text, /unknown tool/);
});

test("MCP AGENTS.md stays byte-, mtime-, and inode-identical across queue/promote/archive/consolidate/check_tools/init", async (t) => {
  const project = makeTempDir("sim-mcp-invariance-");
  t.after(() => rmDir(project));
  copyToyProject(project, true);

  const initRes = await executeSimTool("init", { cwd: project });
  assert.equal(Boolean(initRes.isError), false, initRes.text);

  const agentsPath = path.join(project, "AGENTS.md");
  const fixedTime = new Date(Date.now() - 60_000);
  fs.utimesSync(agentsPath, fixedTime, fixedTime);
  const initialBytes = fs.readFileSync(agentsPath);
  const initialStat = fs.statSync(agentsPath);

  const assertAgentsUntouched = (step: string) => {
    assert.deepEqual(fs.readFileSync(agentsPath), initialBytes, `AGENTS.md bytes changed after ${step}`);
    const st = fs.statSync(agentsPath);
    assert.equal(st.mtimeMs, initialStat.mtimeMs, `AGENTS.md mtime changed after ${step}`);
    assert.equal(st.ino, initialStat.ino, `AGENTS.md inode changed after ${step}`);
  };

  // queue + promote (create + update)
  const q1 = await executeSimTool("queue", {
    cwd: project,
    name: "MCP cache bug",
    what: "Tried bypass",
    observed: "Still broken",
    verdict: "falsified",
  });
  assert.equal(Boolean(q1.isError), false, q1.text);
  assertAgentsUntouched("queue (create)");
  const p1 = await executeSimTool("promote", { cwd: project, id: "Q1" });
  assert.equal(Boolean(p1.isError), false, p1.text);
  assertAgentsUntouched("promote (create)");

  const q2 = await executeSimTool("queue", {
    cwd: project,
    id: "P1",
    what: "Tried key prefix",
    observed: "Partially fixed",
    verdict: "partial",
  });
  assert.equal(Boolean(q2.isError), false, q2.text);
  assertAgentsUntouched("queue (update)");
  const p2 = await executeSimTool("promote", { cwd: project, id: "Q1" });
  assert.equal(Boolean(p2.isError), false, p2.text);
  assertAgentsUntouched("promote (update)");

  // archive & unarchive
  assert.equal(Boolean((await executeSimTool("archive", { cwd: project, id: "P1" })).isError), false);
  assertAgentsUntouched("archive");
  assert.equal(Boolean((await executeSimTool("archive", { cwd: project, id: "P1", archived: false })).isError), false);
  assertAgentsUntouched("unarchive");

  // consolidate
  await recordDirect({
    cwd: project,
    name: "Duplicate MCP cache bug",
    what: "Another check",
    observed: "Same root cause",
    verdict: "falsified",
  });
  assert.equal(
    Boolean(
      (await executeSimTool("consolidate", { cwd: project, sources: ["P1", "P2"], name: "Unified MCP cache bug" }))
        .isError,
    ),
    false,
  );
  assertAgentsUntouched("consolidate");

  // check_tools + promote_skills
  makeTool(project, "mcp-helper.sh", "#!/bin/sh\necho ok\n");
  const badTools = await executeSimTool("check_tools", { cwd: project });
  assert.equal(badTools.isError, true);
  assertAgentsUntouched("check_tools (failing)");

  const draftsDir = path.join(project, ".sim", "skill-drafts");
  fs.mkdirSync(draftsDir, { recursive: true });
  fs.writeFileSync(
    path.join(draftsDir, "mcp-helper.md"),
    "---\nname: mcp-helper\ndescription: MCP helper script\n---\n\n# mcp-helper\n",
    "utf8",
  );
  const promoted = await executeSimTool("promote", { cwd: project, skills: true });
  assert.equal(Boolean(promoted.isError), false, promoted.text);
  assertAgentsUntouched("promote (skills)");

  // re-init
  const resynced = await executeSimTool("init", { cwd: project });
  assert.equal(Boolean(resynced.isError), false, resynced.text);
  assert.ok(resynced.text.includes("sync:   AGENTS.md (unchanged)"));
  assertAgentsUntouched("init");
});

test("MCP init emits a non-fatal warning when tools_dir has undocumented scripts and no warning when clean", async (t) => {
  const dirty = makeTempDir("sim-mcp-init-dirty-");
  t.after(() => rmDir(dirty));
  copyToyProject(dirty, false);
  makeTool(dirty, "preexisting.sh", "#!/bin/sh\necho hi\n");

  const firstDirtyInit = await executeSimTool("init", { cwd: dirty });
  assert.equal(Boolean(firstDirtyInit.isError), false, firstDirtyInit.text);
  assert.ok(firstDirtyInit.text.includes("Initialized sim-harness"));
  assert.ok(firstDirtyInit.text.includes("warning: Undocumented tool(s) in tools/: preexisting."));

  // Malformed SKILL.md frontmatter still produces a non-fatal warning naming the validation problem
  const badSkillPath = path.join(dirty, ".agents", "skills", "preexisting", "SKILL.md");
  fs.mkdirSync(path.dirname(badSkillPath), { recursive: true });
  fs.writeFileSync(badSkillPath, "---\nname: wrong-name\ndescription: mismatch\n---\n", "utf8");
  const malformedInit = await executeSimTool("init", { cwd: dirty });
  assert.equal(Boolean(malformedInit.isError), false, malformedInit.text);
  assert.ok(malformedInit.text.includes("warning: Undocumented tool(s) in tools/: preexisting (invalid SKILL.md:"));

  // Combined sync failure + undocumented tool: isError is true and BOTH warning and sync error are emitted
  fs.mkdirSync(path.join(dirty, "broken-target"), { recursive: true });
  const combinedFail = await executeSimTool("init", {
    cwd: dirty,
    sync_targets: ["broken-target"],
  });
  assert.equal(combinedFail.isError, true);
  assert.ok(combinedFail.text.includes("warning: Undocumented tool(s) in tools/: preexisting (invalid SKILL.md:"));
  assert.ok(combinedFail.text.includes("error: sync failed for broken-target:"));

  // Clean repo (no tools yet): no warning; then add tool -> warn; disable -> silent; document -> silent
  const project = makeTempDir("sim-mcp-init-tools-");
  t.after(() => rmDir(project));
  copyToyProject(project, false);

  const cleanInit = await executeSimTool("init", { cwd: project });
  assert.equal(Boolean(cleanInit.isError), false, cleanInit.text);
  assert.equal(cleanInit.text.includes("warning:"), false);

  makeTool(project, "audit-helper.sh", "#!/bin/sh\necho hi\n");
  const warnInit = await executeSimTool("init", { cwd: project });
  assert.equal(Boolean(warnInit.isError), false, warnInit.text);
  assert.ok(warnInit.text.includes("Reconfigured sim-harness"));
  assert.ok(warnInit.text.includes("warning: Undocumented tool(s) in tools/: audit-helper."));

  // Disabling tools_dir omits the tool warning
  const disabledInit = await executeSimTool("init", { cwd: project, tools_dir: "" });
  assert.equal(Boolean(disabledInit.isError), false, disabledInit.text);
  assert.equal(disabledInit.text.includes("Undocumented tool"), false);

  // Documenting the script and re-enabling tools_dir clears the warning
  makeSkill(project, "audit-helper", "Audit helper");
  const docInit = await executeSimTool("init", { cwd: project, tools_dir: "tools" });
  assert.equal(Boolean(docInit.isError), false, docInit.text);
  assert.equal(docInit.text.includes("warning:"), false);
});

test("linked Git worktrees resolve ledger ops to primary worktree (tracked & local), reject init, and scope check_tools/promote_skills locally", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }

  const base = makeTempDir("sim-wt-");
  t.after(() => rmDir(base));
  const primary = path.join(base, "primary");
  const wt = path.join(base, "wt-feature");
  fs.mkdirSync(primary, { recursive: true });
  copyToyProject(primary, true);

  // 1. Tracked mode: initialize primary, commit .sim/, create linked worktree wt
  const initRes = await executeSimTool("init", { cwd: primary });
  assert.equal(Boolean(initRes.isError), false, initRes.text);
  await recordDirect({
    cwd: primary,
    name: "Baseline bug",
    what: "Initial check",
    observed: "Reproduced",
    verdict: "falsified",
  });
  spawnSync("git", ["add", "."], { cwd: primary, encoding: "utf8" });
  spawnSync("git", ["commit", "-q", "-m", "init with tracked sim"], { cwd: primary, encoding: "utf8" });

  const wtAdd = spawnSync("git", ["worktree", "add", "-q", "-b", "feat/wt", wt], { cwd: primary, encoding: "utf8" });
  assert.equal(wtAdd.status, 0, wtAdd.stderr);
  t.after(() => {
    spawnSync("git", ["worktree", "remove", "--force", wt], { cwd: primary, encoding: "utf8" });
  });

  // Record snapshot of wt's checked-out .sim/ledger.json — it must remain untouched!
  const wtLedgerPath = path.join(wt, ".sim", "ledger.json");
  const wtLedgerBefore = fs.readFileSync(wtLedgerPath, "utf8");

  // Record P2 on primary AFTER wt branched — summary from wt must immediately see P2!
  await recordDirect({
    cwd: primary,
    name: "Post-branch primary bug",
    what: "Recorded on main",
    observed: "Seen on main",
    verdict: "fixed",
  });
  const wtSummary = await executeSimTool("summary", { cwd: wt });
  assert.equal(Boolean(wtSummary.isError), false, wtSummary.text);
  assert.ok(wtSummary.text.includes("Post-branch primary bug"), wtSummary.text);

  // Queueing from wt writes to primary's .sim/queue.json and promoting from primary leaves wt's ledger untouched
  const wtQueued = await executeSimTool("queue", {
    cwd: path.join(wt, "src"),
    name: "Worktree discovery",
    what: "Tested in worktree",
    observed: "Recorded on primary",
    verdict: "partial",
  });
  assert.equal(Boolean(wtQueued.isError), false, wtQueued.text);
  assert.equal(fs.existsSync(path.join(primary, ".sim", "queue.json")), true);
  assert.equal(fs.existsSync(path.join(wt, ".sim", "queue.json")), false);

  // Default summary from wt or primary hides unaccepted queue; primary summary(include_queue: true) sees it
  assert.equal((await executeSimTool("summary", { cwd: wt })).text.includes("Worktree discovery"), false);
  assert.equal((await executeSimTool("summary", { cwd: primary })).text.includes("Worktree discovery"), false);
  assert.ok(
    (await executeSimTool("summary", { cwd: primary, include_queue: true })).text.includes("Worktree discovery"),
  );

  const promotedWt = await executeSimTool("promote", { cwd: primary, id: "Q1", git: false });
  assert.equal(Boolean(promotedWt.isError), false, promotedWt.text);
  assert.ok(promotedWt.text.includes("Created P3"));
  assert.equal(fs.readFileSync(wtLedgerPath, "utf8"), wtLedgerBefore, "linked worktree .sim/ledger.json must not be modified");
  const primarySummary = await executeSimTool("summary", { cwd: primary });
  assert.ok(primarySummary.text.includes("Worktree discovery"));

  // init inside linked worktree is rejected cleanly pointing to primary
  const wtInit = await executeSimTool("init", { cwd: wt });
  assert.equal(wtInit.isError, true);
  assert.match(wtInit.text, /cannot run 'init' inside a linked git worktree/);
  assert.ok(wtInit.text.includes(primary));

  // check_tools & promote(skills: true) in wt inspect/promote wt's own tools/ & .sim/skill-drafts/
  makeTool(wt, "wt-probe.sh", "#!/bin/sh\necho wt\n");
  const wtCheckFail = await executeSimTool("check_tools", { cwd: wt });
  assert.equal(wtCheckFail.isError, true);
  assert.ok(wtCheckFail.text.includes("tools/wt-probe.sh"));
  // Primary has no tools/wt-probe.sh so primary check_tools stays clean
  const primaryCheck = await executeSimTool("check_tools", { cwd: primary });
  assert.equal(Boolean(primaryCheck.isError), false, primaryCheck.text);

  const wtDrafts = path.join(wt, ".sim", "skill-drafts");
  fs.mkdirSync(wtDrafts, { recursive: true });
  fs.writeFileSync(
    path.join(wtDrafts, "wt-probe.md"),
    "---\nname: wt-probe\ndescription: Probe inside worktree\n---\n\n# wt-probe\n",
    "utf8",
  );
  const wtPromo = await executeSimTool("promote", { cwd: wt, skills: true });
  assert.equal(Boolean(wtPromo.isError), false, wtPromo.text);
  assert.equal(fs.existsSync(path.join(wt, ".agents", "skills", "wt-probe", "SKILL.md")), true);
  assert.equal(fs.existsSync(path.join(primary, ".agents", "skills", "wt-probe", "SKILL.md")), false);

  // Queueing from linked worktree after multi-commit work records exact fork base_commit, tip_commit, branch, and worktree
  const forkBase = spawnSync("git", ["rev-parse", "HEAD"], { cwd: wt, encoding: "utf8" }).stdout.trim();
  // Advance primary independently to prove merge-base still resolves the exact fork point
  fs.writeFileSync(path.join(primary, "main-only.txt"), "main\n", "utf8");
  spawnSync("git", ["add", "main-only.txt"], { cwd: primary, encoding: "utf8" });
  spawnSync("git", ["commit", "-q", "-m", "advance primary"], { cwd: primary, encoding: "utf8" });

  // Make two commits inside the linked worktree
  fs.writeFileSync(path.join(wt, "feat-1.txt"), "commit 1\n", "utf8");
  spawnSync("git", ["add", "feat-1.txt"], { cwd: wt, encoding: "utf8" });
  spawnSync("git", ["commit", "-q", "-m", "wt commit 1"], { cwd: wt, encoding: "utf8" });
  const wtCommit1 = spawnSync("git", ["rev-parse", "HEAD"], { cwd: wt, encoding: "utf8" }).stdout.trim();

  fs.writeFileSync(path.join(wt, "feat-2.txt"), "commit 2\n", "utf8");
  spawnSync("git", ["add", "feat-2.txt"], { cwd: wt, encoding: "utf8" });
  spawnSync("git", ["commit", "-q", "-m", "wt commit 2"], { cwd: wt, encoding: "utf8" });
  const wtCommit2 = spawnSync("git", ["rev-parse", "HEAD"], { cwd: wt, encoding: "utf8" }).stdout.trim();

  const wtQueue = await executeSimTool("queue", {
    cwd: wt,
    name: "Queued from linked worktree",
    what: "Proposed multi-commit fix awaiting feedback",
    predicted: "Resolves flicker",
  });
  assert.equal(Boolean(wtQueue.isError), false, wtQueue.text);
  assert.equal(fs.existsSync(path.join(primary, ".sim", "queue.json")), true);
  assert.equal(fs.existsSync(path.join(wt, ".sim", "queue.json")), false);
  assert.equal((await executeSimTool("summary", { cwd: primary })).text.includes("Queued from linked worktree"), false);
  const coordSummary = await executeSimTool("summary", { cwd: primary, include_queue: true });
  assert.ok(coordSummary.text.includes("Queued from linked worktree"));
  assert.ok(coordSummary.text.includes(`git: feat/wt ${forkBase.slice(0, 7)}..${wtCommit2.slice(0, 7)}`), coordSummary.text);

  const q1Detail = await executeSimTool("find", { cwd: primary, id: "Q1" });
  assert.equal(Boolean(q1Detail.isError), false, q1Detail.text);
  assert.ok(q1Detail.text.includes(`git: branch=feat/wt base=${forkBase} tip=${wtCommit2}`), q1Detail.text);
  assert.ok(q1Detail.text.includes(`worktree: ${wt}`), q1Detail.text);

  const q1Json = JSON.parse((await executeSimTool("find", { cwd: primary, id: "Q1", json: true })).text);
  assert.equal(q1Json.branch, "feat/wt");
  assert.equal(q1Json.worktree, wt);
  assert.equal(q1Json.base_commit, forkBase);
  assert.equal(q1Json.tip_commit, wtCommit2);

  // Commit hash verification rejects nonexistent hashes, flag-like refs, and non-ancestor ranges
  const badBase = await executeSimTool("queue", {
    cwd: wt,
    name: "Bad base",
    what: "Should reject bogus base",
    base_commit: "deadbeefdeadbeef",
  });
  assert.equal(badBase.isError, true);
  assert.match(badBase.text, /invalid base_commit/);

  const badTip = await executeSimTool("queue", {
    cwd: wt,
    name: "Bad tip",
    what: "Should reject bogus tip",
    tip_commit: "--all",
  });
  assert.equal(badTip.isError, true);
  assert.match(badTip.text, /invalid tip_commit/);

  const swappedRange = await executeSimTool("queue", {
    cwd: wt,
    name: "Swapped range",
    what: "Should reject non-ancestor base",
    base_commit: wtCommit2,
    tip_commit: wtCommit1,
  });
  assert.equal(swappedRange.isError, true);
  assert.match(swappedRange.text, /not an ancestor of tip_commit/);

  assert.equal(Boolean((await executeSimTool("promote", { cwd: primary, id: "Q1", dismiss: true, git: false })).isError), false);

  // 2. Local mode: even when linked worktree has NO .sim/ directory at all, summary & queue still work!
  fs.rmSync(path.join(wt, ".sim"), { recursive: true, force: true });
  const localSummary = await executeSimTool("summary", { cwd: wt });
  assert.equal(Boolean(localSummary.isError), false, localSummary.text);
  assert.ok(localSummary.text.includes("Worktree discovery"));
  const localQueue = await executeSimTool("queue", {
    cwd: wt,
    name: "Local mode worktree queue",
    what: "Queued with no local .sim dir",
    observed: "Resolved to primary",
    verdict: "fixed",
  });
  assert.equal(Boolean(localQueue.isError), false, localQueue.text);
  assert.equal(fs.existsSync(path.join(wt, ".sim")), false, "linked worktree must not create a local .sim/");
  const localPromote = await executeSimTool("promote", { cwd: primary, id: "Q1", git: false });
  assert.equal(Boolean(localPromote.isError), false, localPromote.text);
  assert.equal(fs.existsSync(path.join(wt, ".sim")), false, "linked worktree must not create a local .sim/");
});

test("promote handles Git state: merge, conflicts, falsified/dismiss drop, shared worktrees, primary revert, and git:false", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }

  const base = makeTempDir("sim-git-promo-");
  t.after(() => rmDir(base));
  const primary = path.join(base, "primary");
  fs.mkdirSync(primary, { recursive: true });
  copyToyProject(primary, true);

  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };

  assert.equal(Boolean((await executeSimTool("init", { cwd: primary })).isError), false);
  fs.writeFileSync(path.join(primary, "shared.txt"), "initial\n", "utf8");
  git(primary, "add", ".");
  git(primary, "commit", "-q", "-m", "initial commit");

  // 1. Linked worktree multi-commit land -> merges into primary, removes worktree & branch
  const wt1 = path.join(base, "wt-land");
  git(primary, "worktree", "add", "-q", "-b", "feat/land", wt1);
  fs.writeFileSync(path.join(wt1, "land-1.txt"), "one\n", "utf8");
  git(wt1, "add", "land-1.txt");
  git(wt1, "commit", "-q", "-m", "land commit 1");
  fs.writeFileSync(path.join(wt1, "land-2.txt"), "two\n", "utf8");
  git(wt1, "add", "land-2.txt");
  git(wt1, "commit", "-q", "-m", "land commit 2");

  const qLand = await executeSimTool("queue", {
    cwd: wt1,
    name: "Multi-commit landing",
    what: "Implemented feature across two commits",
    observed: "Passes tests",
    verdict: "fixed",
  });
  assert.equal(Boolean(qLand.isError), false, qLand.text);

  const pLand = await executeSimTool("promote", { cwd: primary, id: "Q1" });
  assert.equal(Boolean(pLand.isError), false, pLand.text);
  assert.ok(pLand.text.includes("Promoted Q1 -> Created P1: attempt 1 fixed"));
  assert.ok(pLand.text.includes("git: cherry-picked "));
  assert.ok(pLand.text.includes(`git: removed worktree ${wt1}`));
  assert.ok(pLand.text.includes("git: deleted branch feat/land"));
  assert.equal(fs.existsSync(path.join(primary, "land-1.txt")), true);
  assert.equal(fs.existsSync(path.join(primary, "land-2.txt")), true);
  assert.equal(fs.existsSync(wt1), false);
  assert.notEqual(spawnSync("git", ["show-ref", "--verify", "--quiet", "refs/heads/feat/land"], { cwd: primary }).status, 0);

  // 2. Cherry-pick conflict -> reports conflicted files, keeps Q# queued & ledger untouched, finishes cleanly after --continue
  const wt2 = path.join(base, "wt-conflict");
  git(primary, "worktree", "add", "-q", "-b", "feat/conflict", wt2);
  fs.writeFileSync(path.join(wt2, "shared.txt"), "from worktree\n", "utf8");
  git(wt2, "add", "shared.txt");
  git(wt2, "commit", "-q", "-m", "edit shared in wt2");

  fs.writeFileSync(path.join(primary, "shared.txt"), "from primary\n", "utf8");
  git(primary, "add", "shared.txt");
  git(primary, "commit", "-q", "-m", "edit shared in primary");

  assert.equal(
    Boolean(
      (
        await executeSimTool("queue", {
          cwd: wt2,
          name: "Conflicting change",
          what: "Edited shared.txt on branch",
          predicted: "Should trigger conflict",
        })
      ).isError,
    ),
    false,
  );

  const conflictRes = await executeSimTool("promote", {
    cwd: primary,
    id: "Q1",
    observed: "Needs conflict resolution",
    verdict: "fixed",
  });
  assert.equal(conflictRes.isError, true);
  assert.match(conflictRes.text, /cherry-pick conflict while landing Q1/);
  assert.ok(conflictRes.text.includes("shared.txt"));
  // Q1 still in queue; ledger still has only P1
  assert.equal(fs.existsSync(path.join(primary, ".sim", "queue.json")), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(primary, ".sim", "ledger.json"), "utf8")).problems.length, 1);

  // Summary & find show conflict state; re-running without continue reports unfinished cherry-pick
  const sumConflict = await executeSimTool("summary", { cwd: primary, include_queue: true });
  assert.ok(sumConflict.text.includes("conflict pending: cherry-pick"), sumConflict.text);
  const findConflict = await executeSimTool("find", { cwd: primary, id: "Q1" });
  assert.ok(findConflict.text.includes("pending_git_op: cherry-pick"), findConflict.text);

  const midPick = await executeSimTool("promote", {
    cwd: primary,
    id: "Q1",
    observed: "Still mid-cherry-pick",
    verdict: "fixed",
  });
  assert.equal(midPick.isError, true);
  assert.match(midPick.text, /unfinished cherry-pick/);

  // Agent resolves conflict and stages with git add, then calls promote(continue: true) — auto-continues cherry-pick, cleans up wt2 & feat/conflict, and finishes ledger!
  fs.writeFileSync(path.join(primary, "shared.txt"), "resolved both\n", "utf8");
  git(primary, "add", "shared.txt");

  const resolvedPromote = await executeSimTool("promote", {
    cwd: primary,
    id: "Q1",
    continue: true,
  });
  assert.equal(Boolean(resolvedPromote.isError), false, resolvedPromote.text);
  assert.ok(resolvedPromote.text.includes("Promoted Q1 -> Created P2: attempt 1 fixed"));
  assert.ok(resolvedPromote.text.includes(`git: removed worktree ${wt2}`), resolvedPromote.text);
  assert.ok(resolvedPromote.text.includes("git: deleted branch feat/conflict"), resolvedPromote.text);
  assert.equal(fs.existsSync(wt2), false);
  assert.equal(fs.existsSync(path.join(primary, ".sim", "queue.json")), false);

  // 3. Falsified (reverted: true) from linked worktree -> records P3 in ledger, does NOT merge, removes worktree & branch
  const wt3 = path.join(base, "wt-falsified");
  git(primary, "worktree", "add", "-q", "-b", "feat/falsified", wt3);
  fs.writeFileSync(path.join(wt3, "bad-attempt.txt"), "bad\n", "utf8");
  git(wt3, "add", "bad-attempt.txt");
  git(wt3, "commit", "-q", "-m", "bad attempt");

  assert.equal(
    Boolean(
      (
        await executeSimTool("queue", {
          cwd: wt3,
          name: "Failed hypothesis",
          what: "Added bad-attempt.txt",
          observed: "Did not fix bug",
          verdict: "falsified",
        })
      ).isError,
    ),
    false,
  );
  const pFalsified = await executeSimTool("promote", { cwd: primary, id: "Q1" });
  assert.equal(Boolean(pFalsified.isError), false, pFalsified.text);
  assert.ok(pFalsified.text.includes("Created P3: attempt 1 falsified (reverted)"));
  assert.ok(pFalsified.text.includes(`git: removed worktree ${wt3}`));
  assert.ok(pFalsified.text.includes("git: deleted branch feat/falsified"));
  assert.equal(fs.existsSync(path.join(primary, "bad-attempt.txt")), false);
  assert.equal(fs.existsSync(wt3), false);

  // 4. Dismiss from linked worktree -> drops worktree & branch, never writes ledger
  const wt4 = path.join(base, "wt-dismiss");
  git(primary, "worktree", "add", "-q", "-b", "feat/dismiss", wt4);
  fs.writeFileSync(path.join(wt4, "noise.txt"), "noise\n", "utf8");
  git(wt4, "add", "noise.txt");
  git(wt4, "commit", "-q", "-m", "noise commit");
  await executeSimTool("queue", { cwd: wt4, name: "Noisy attempt", what: "Scratch edit" });
  const dismissed = await executeSimTool("promote", { cwd: primary, id: "Q1", dismiss: true });
  assert.equal(Boolean(dismissed.isError), false, dismissed.text);
  assert.ok(dismissed.text.includes("Dismissed Q1"));
  assert.ok(dismissed.text.includes(`git: removed worktree ${wt4}`));
  assert.equal(fs.existsSync(path.join(primary, "noise.txt")), false);
  assert.equal(fs.existsSync(wt4), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(primary, ".sim", "ledger.json"), "utf8")).problems.length, 3);

  // 5. Shared linked worktree: dismissing older stacked Q1 rebases Q2 on the worktree branch so promoting Q2 lands ONLY Q2!
  const wt5 = path.join(base, "wt-shared");
  git(primary, "worktree", "add", "-q", "-b", "feat/shared", wt5);
  const wt5Base = git(wt5, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(wt5, "part1.txt"), "p1\n", "utf8");
  git(wt5, "add", "part1.txt");
  git(wt5, "commit", "-q", "-m", "part 1");
  const wt5C1 = git(wt5, "rev-parse", "HEAD");
  await executeSimTool("queue", {
    cwd: wt5,
    name: "Shared part 1 (to drop)",
    what: "Part 1",
    base_commit: wt5Base,
    tip_commit: wt5C1,
  });

  fs.writeFileSync(path.join(wt5, "part2.txt"), "p2\n", "utf8");
  git(wt5, "add", "part2.txt");
  git(wt5, "commit", "-q", "-m", "part 2");
  const wt5C2 = git(wt5, "rev-parse", "HEAD");
  await executeSimTool("queue", {
    cwd: wt5,
    name: "Shared part 2 (to keep)",
    what: "Part 2",
    observed: "done",
    verdict: "fixed",
    base_commit: wt5C1,
    tip_commit: wt5C2,
  });

  const dropShared1 = await executeSimTool("promote", { cwd: primary, id: "Q1", dismiss: true });
  assert.equal(Boolean(dropShared1.isError), false, dropShared1.text);
  assert.ok(dropShared1.text.includes("remapped Q2"), dropShared1.text);
  assert.ok(dropShared1.text.includes("still referenced by Q2"), dropShared1.text);
  assert.equal(fs.existsSync(wt5), true);
  assert.equal(fs.existsSync(path.join(wt5, "part1.txt")), false);
  assert.equal(fs.existsSync(path.join(wt5, "part2.txt")), true);

  const q2AfterRemap = JSON.parse((await executeSimTool("find", { cwd: primary, id: "Q2", json: true })).text);
  const wt5NewHead = git(wt5, "rev-parse", "HEAD");
  assert.equal(q2AfterRemap.base_commit, wt5Base);
  assert.equal(q2AfterRemap.tip_commit, wt5NewHead);

  const pShared2 = await executeSimTool("promote", { cwd: primary, id: "Q2" });
  assert.equal(Boolean(pShared2.isError), false, pShared2.text);
  assert.ok(pShared2.text.includes("git: cherry-picked "));
  assert.ok(pShared2.text.includes(`git: removed worktree ${wt5}`));
  assert.equal(fs.existsSync(wt5), false);
  assert.equal(fs.existsSync(path.join(primary, "part1.txt")), false, "dismissed Q1 commit must NOT leak into primary");
  assert.equal(fs.existsSync(path.join(primary, "part2.txt")), true);

  // 5b. Auto-chaining + out-of-order cherry-pick on a shared linked worktree (NO manual base_commit/tip_commit needed!):
  const wt5b = path.join(base, "wt-out-of-order");
  git(primary, "worktree", "add", "-q", "-b", "feat/ooo", wt5b);
  const oooBase = git(wt5b, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(wt5b, "ooo-1.txt"), "o1\n", "utf8");
  git(wt5b, "add", "ooo-1.txt");
  git(wt5b, "commit", "-q", "-m", "ooo commit 1");
  const oooC1 = git(wt5b, "rev-parse", "HEAD");
  await executeSimTool("queue", {
    cwd: wt5b,
    name: "OOO part 1",
    what: "First stacked commit",
  });

  fs.writeFileSync(path.join(wt5b, "ooo-2.txt"), "o2\n", "utf8");
  git(wt5b, "add", "ooo-2.txt");
  git(wt5b, "commit", "-q", "-m", "ooo commit 2");
  const oooC2 = git(wt5b, "rev-parse", "HEAD");
  await executeSimTool("queue", {
    cwd: wt5b,
    name: "OOO part 2",
    what: "Second stacked commit",
    observed: "Independently verified",
    verdict: "fixed",
  });

  // Verify Q2 auto-chained base_commit = oooC1 (from Q1's tip_commit) and tip_commit = oooC2!
  const oooQ1 = JSON.parse((await executeSimTool("find", { cwd: primary, id: "Q1", json: true })).text);
  const oooQ2 = JSON.parse((await executeSimTool("find", { cwd: primary, id: "Q2", json: true })).text);
  assert.equal(oooQ1.base_commit, oooBase);
  assert.equal(oooQ1.tip_commit, oooC1);
  assert.equal(oooQ2.base_commit, oooC1);
  assert.equal(oooQ2.tip_commit, oooC2);

  // Promote Q2 first: lands ONLY ooo-2.txt (never leaks ooo-1.txt!) and keeps wt5b for Q1
  const pOoo2 = await executeSimTool("promote", { cwd: primary, id: "Q2" });
  assert.equal(Boolean(pOoo2.isError), false, pOoo2.text);
  assert.ok(pOoo2.text.includes("git: cherry-picked "));
  assert.ok(pOoo2.text.includes("still referenced by Q1"));
  assert.equal(fs.existsSync(path.join(primary, "ooo-1.txt")), false, "Q1 commit must NOT leak when cherry-picking Q2");
  assert.equal(fs.existsSync(path.join(primary, "ooo-2.txt")), true);
  assert.equal(fs.existsSync(wt5b), true);

  // Dismiss Q1 next: removes wt5b and feat/ooo cleanly
  const dOoo1 = await executeSimTool("promote", { cwd: primary, id: "Q1", dismiss: true });
  assert.equal(Boolean(dOoo1.isError), false, dOoo1.text);
  assert.ok(dOoo1.text.includes(`git: removed worktree ${wt5b}`));
  assert.equal(fs.existsSync(wt5b), false);
  assert.equal(fs.existsSync(path.join(primary, "ooo-1.txt")), false);

  // 6. Primary stacked entries: dismissing older Q1 rebases Q2 & Q3 and remaps their SHAs; dropping HEAD resets to base!
  const stackBase = git(primary, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(primary, "stack-1.txt"), "s1\n", "utf8");
  git(primary, "add", "stack-1.txt");
  git(primary, "commit", "-q", "-m", "stack commit 1");
  const stackC1 = git(primary, "rev-parse", "HEAD");
  await executeSimTool("queue", {
    cwd: primary,
    name: "Stack 1",
    what: "Added stack-1.txt",
    base_commit: stackBase,
    tip_commit: stackC1,
  });

  fs.writeFileSync(path.join(primary, "stack-2.txt"), "s2\n", "utf8");
  git(primary, "add", "stack-2.txt");
  git(primary, "commit", "-q", "-m", "stack commit 2");
  const stackC2 = git(primary, "rev-parse", "HEAD");
  await executeSimTool("queue", {
    cwd: primary,
    name: "Stack 2",
    what: "Added stack-2.txt",
    base_commit: stackC1,
    tip_commit: stackC2,
  });

  fs.writeFileSync(path.join(primary, "stack-3.txt"), "s3\n", "utf8");
  git(primary, "add", "stack-3.txt");
  git(primary, "commit", "-q", "-m", "stack commit 3");
  const stackC3 = git(primary, "rev-parse", "HEAD");
  await executeSimTool("queue", {
    cwd: primary,
    name: "Stack 3",
    what: "Added stack-3.txt",
    base_commit: stackC2,
    tip_commit: stackC3,
  });

  // Dismiss Q1 (oldest): rebases Q2 & Q3 onto stackBase, removes stack-1.txt commit for real, remaps Q2 & Q3, preserves uncommitted .sim/ledger.json!
  const ledgerBeforeRebase = fs.readFileSync(path.join(primary, ".sim", "ledger.json"), "utf8");
  const dropStack1 = await executeSimTool("promote", { cwd: primary, id: "Q1", dismiss: true });
  assert.equal(Boolean(dropStack1.isError), false, dropStack1.text);
  assert.ok(dropStack1.text.includes("rebased 2 commit(s); remapped Q2, Q3"), dropStack1.text);
  assert.equal(fs.existsSync(path.join(primary, "stack-1.txt")), false);
  assert.equal(fs.existsSync(path.join(primary, "stack-2.txt")), true);
  assert.equal(fs.existsSync(path.join(primary, "stack-3.txt")), true);
  assert.equal(git(primary, "log", "--format=%s").includes("stack commit 1"), false, "stack commit 1 must be excised from history");
  assert.equal(fs.readFileSync(path.join(primary, ".sim", "ledger.json"), "utf8"), ledgerBeforeRebase);

  const q2Stack = JSON.parse((await executeSimTool("find", { cwd: primary, id: "Q2", json: true })).text);
  const q3Stack = JSON.parse((await executeSimTool("find", { cwd: primary, id: "Q3", json: true })).text);
  assert.equal(q2Stack.base_commit, stackBase);
  assert.equal(q3Stack.base_commit, q2Stack.tip_commit);
  assert.equal(q3Stack.tip_commit, git(primary, "rev-parse", "HEAD"));

  // Dismiss Q3 (now at HEAD): resets cleanly back to Q2's tip commit!
  const dropStack3 = await executeSimTool("promote", { cwd: primary, id: "Q3", dismiss: true });
  assert.equal(Boolean(dropStack3.isError), false, dropStack3.text);
  assert.ok(dropStack3.text.includes(`reset to ${q2Stack.tip_commit.slice(0, 7)}`), dropStack3.text);
  assert.equal(git(primary, "rev-parse", "HEAD"), q2Stack.tip_commit);
  assert.equal(fs.existsSync(path.join(primary, "stack-3.txt")), false);
  assert.equal(fs.existsSync(path.join(primary, "stack-2.txt")), true);

  // Clean up Q2 (promote as fixed)
  const keepStack2 = await executeSimTool("promote", { cwd: primary, id: "Q2", observed: "Kept stack-2", verdict: "fixed" });
  assert.equal(Boolean(keepStack2.isError), false, keepStack2.text);

  // 7. Rebase conflict on primary with stacked Q2 & Q3 -> promote(continue: true) finishes rebase AND remaps Q2 & Q3!
  const confBase = git(primary, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(primary, "shared.txt"), "v2 from experiment\n", "utf8");
  git(primary, "add", "shared.txt");
  git(primary, "commit", "-q", "-m", "experiment edit shared");
  await executeSimTool("queue", {
    cwd: primary,
    name: "Primary rebase conflict test",
    what: "Edited shared.txt to v2",
    base_commit: confBase,
  });
  fs.writeFileSync(path.join(primary, "shared.txt"), "v3 later change on same line\n", "utf8");
  git(primary, "add", "shared.txt");
  git(primary, "commit", "-q", "-m", "later edit on same line");
  // Q2 auto-chains base_commit from Q1's tip_commit
  await executeSimTool("queue", {
    cwd: primary,
    name: "Stacked Q2 over conflict",
    what: "Edited shared.txt to v3",
  });
  fs.writeFileSync(path.join(primary, "after-conflict.txt"), "after\n", "utf8");
  git(primary, "add", "after-conflict.txt");
  git(primary, "commit", "-q", "-m", "commit after conflict");
  // Q3 auto-chains base_commit from Q2's tip_commit
  await executeSimTool("queue", {
    cwd: primary,
    name: "Stacked Q3 over Q2",
    what: "Added after-conflict.txt",
  });

  const rebConf = await executeSimTool("promote", {
    cwd: primary,
    id: "Q1",
    observed: "Falsified after later edit",
    verdict: "falsified",
  });
  assert.equal(rebConf.isError, true);
  assert.match(rebConf.text, /rebase conflict while removing Q1/);
  assert.ok(rebConf.text.includes("shared.txt"));
  assert.equal(fs.existsSync(path.join(primary, ".sim", "queue.json")), true);

  // Re-running without continue while unfinished rebase exists reports unfinished rebase cleanly
  const midRebase = await executeSimTool("promote", {
    cwd: primary,
    id: "Q1",
    observed: "Still mid-rebase",
    verdict: "falsified",
  });
  assert.equal(midRebase.isError, true);
  assert.match(midRebase.text, /unfinished rebase/);

  // Agent resolves conflict and runs git add, then calls promote(continue: true) — finishes rebase AND remaps Q2 & Q3!
  fs.writeFileSync(path.join(primary, "shared.txt"), "v3 without v2\n", "utf8");
  git(primary, "add", "shared.txt");

  const finishContinue = await executeSimTool("promote", {
    cwd: primary,
    id: "Q1",
    continue: true,
  });
  assert.equal(Boolean(finishContinue.isError), false, finishContinue.text);
  assert.ok(finishContinue.text.includes("Promoted Q1 -> Created P7: attempt 1 falsified (reverted)"));
  assert.ok(finishContinue.text.includes("remapped Q2, Q3"), finishContinue.text);

  const q2Remapped = JSON.parse((await executeSimTool("find", { cwd: primary, id: "Q2", json: true })).text);
  const q3Remapped = JSON.parse((await executeSimTool("find", { cwd: primary, id: "Q3", json: true })).text);
  assert.equal(q2Remapped.base_commit, confBase);
  assert.equal(q3Remapped.base_commit, q2Remapped.tip_commit);
  assert.equal(q3Remapped.tip_commit, git(primary, "rev-parse", "HEAD"));

  // Clean up Q2 and Q3
  assert.equal(Boolean((await executeSimTool("promote", { cwd: primary, id: "Q2", observed: "ok", verdict: "fixed" })).isError), false);
  assert.equal(Boolean((await executeSimTool("promote", { cwd: primary, id: "Q3", observed: "ok", verdict: "fixed" })).isError), false);

  // 8. queue rejects merge commits inside base..tip with squash/rebase/cherry-pick instructions
  const wtMerge = path.join(base, "wt-merge-reject");
  git(primary, "worktree", "add", "-q", "-b", "feat/has-merge", wtMerge);
  fs.writeFileSync(path.join(wtMerge, "branch-work.txt"), "b\n", "utf8");
  git(wtMerge, "add", "branch-work.txt");
  git(wtMerge, "commit", "-q", "-m", "branch work");

  fs.writeFileSync(path.join(primary, "main-parallel.txt"), "m\n", "utf8");
  git(primary, "add", "main-parallel.txt");
  git(primary, "commit", "-q", "-m", "main parallel commit");

  // Merge main into wtMerge creating a merge commit in base..tip
  const primaryBranch = git(primary, "symbolic-ref", "--short", "HEAD");
  git(wtMerge, "-c", "commit.gpgsign=false", "merge", "--no-edit", primaryBranch);
  const badMergeQueue = await executeSimTool("queue", {
    cwd: wtMerge,
    name: "Branch with merge commit",
    what: "Merged main into feature branch",
  });
  assert.equal(badMergeQueue.isError, true);
  assert.match(badMergeQueue.text, /contains merge commit\(s\)/);
  assert.match(badMergeQueue.text, /squash/);
  assert.match(badMergeQueue.text, /cherry-pick/);

  git(primary, "worktree", "remove", "--force", wtMerge);
  git(primary, "branch", "-D", "feat/has-merge");
});
