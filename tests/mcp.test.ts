import * as assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import {
  executeSimTool,
  handleJsonRpcMessage,
  SIM_ACTIONS,
  SIM_TOOL_INPUT_SCHEMA,
  type JsonRpcResponse,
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

  async callSim(args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const res = await this.request("tools/call", { name: "sim", arguments: args });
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

test("stdio MCP server handles initialize, tools/list, and full sim workflow via explicit cwd", async (t) => {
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

  // Notification produces no response; subsequent ping still lines up by id
  client.notify("notifications/initialized");
  const pingRpc = await client.request("ping");
  assert.deepEqual(pingRpc.result, {});

  // 2. tools/list exposes exactly one compact tool named `sim` with all 12 actions + `cwd`
  const listRpc = await client.request("tools/list");
  assert.equal(listRpc.error, undefined);
  const tools = (
    listRpc.result as {
      tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown>; required: string[] } }>;
    }
  ).tools;
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "sim");
  assert.deepEqual(tools[0].inputSchema.required, ["action", "cwd"]);
  const actionSchema = tools[0].inputSchema.properties.action as { enum: string[] };
  assert.deepEqual(actionSchema.enum, [...SIM_ACTIONS]);
  assert.ok("cwd" in tools[0].inputSchema.properties);
  assert.ok("config" in tools[0].inputSchema.properties);
  for (const flatInitKey of [
    "project_name",
    "tools_dir",
    "skills_dir",
    "tool_gate_mode",
    "summary_budget_chars",
    "vcs_mode",
    "sync_targets",
    "force",
  ]) {
    assert.equal(flatInitKey in tools[0].inputSchema.properties, false, `init key '${flatInitKey}' should live under config`);
  }
  // Strict JSON Schema check (Gemini/Antigravity/OpenAI reject untyped properties or array without items)
  for (const [key, rawProp] of Object.entries(tools[0].inputSchema.properties)) {
    const prop = rawProp as { type?: string; items?: unknown };
    assert.ok(typeof prop.type === "string" && prop.type.length > 0, `schema property '${key}' missing type`);
    if (prop.type === "array") {
      assert.ok(prop.items && typeof prop.items === "object", `array property '${key}' missing items`);
    }
  }

  // 3. init against temp project passed via `cwd` (including grouped `config` options + unknown-key rejection)
  const badInitKey = await client.callSim({ action: "init", cwd: project, config: { toolsDir: "scripts" } });
  assert.equal(badInitKey.isError, true);
  assert.match(badInitKey.text, /unknown init config key/);

  const initTool = await client.callSim({
    action: "init",
    cwd: project,
    config: { project_name: "demo" },
  });
  assert.equal(initTool.isError, false, initTool.text);
  assert.ok(initTool.text.includes("Initialized sim-harness"));
  const cfg = JSON.parse(fs.readFileSync(path.join(project, ".sim", "config.json"), "utf8"));
  assert.equal(cfg.summary_budget_chars, 16000);
  assert.equal(cfg.project, "demo");

  // 4. log: falsified defaults reverted=true; reverted=false overrides; partial/fixed default reverted=false
  const l1 = await client.callSim({
    action: "log",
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
  assert.ok(l1.text.includes("Created P1: attempt 1 falsified (reverted)"));

  const l2 = await client.callSim({
    action: "log",
    cwd: project,
    id: "P1",
    what: "Added diagnostic counter in reflection shader",
    predicted: "Draw count is zero",
    observed: "Draw count matches ref; kept counter for diagnostics",
    verdict: "falsified",
    reverted: false,
  });
  assert.equal(l2.isError, false, l2.text);
  assert.ok(l2.text.includes("Updated P1: attempt 2 falsified"));
  assert.equal(l2.text.includes("(reverted)"), false);

  const l3 = await client.callSim({
    action: "log",
    cwd: project,
    id: "P1",
    what: "Switched target to sRGB format",
    observed: "Matches reference",
    verdict: "fixed",
  });
  assert.equal(l3.isError, false, l3.text);
  assert.equal(l3.text.includes("(reverted)"), false);

  // 5. show (JSON + text) verifies reverted flags and optional predicted
  const showJson = await client.callSim({ action: "show", cwd: project, id: "P1", json: true });
  assert.equal(showJson.isError, false, showJson.text);
  const p1 = JSON.parse(showJson.text);
  assert.equal(p1.attempts[0].reverted, true);
  assert.equal("predicted" in p1.attempts[0], false);
  assert.equal(p1.attempts[1].reverted, false);
  assert.equal(p1.attempts[1].predicted, "Draw count is zero");
  assert.equal(p1.attempts[2].reverted, false);

  const showText = await client.callSim({ action: "show", cwd: path.join(project, "src"), id: "p1" });
  assert.equal(showText.isError, false, showText.text);
  assert.ok(showText.text.includes("#1 falsified (reverted)"));
  assert.ok(showText.text.includes("#2 falsified —"));
  assert.ok(showText.text.includes("predicted: Draw count is zero"));

  // 6. summary (full, tag filtering, and binary 1-line index overflow)
  const summary = await client.callSim({ action: "summary", cwd: project });
  assert.equal(summary.isError, false, summary.text);
  assert.ok(summary.text.includes("**P1** [vulkan, reflections | 2 falsified, 1 fixed]: Reflections dark on case_04"));
  assert.ok(summary.text.includes("A1 ✗ falsified (reverted): Flipped projection Y"));
  assert.ok(summary.text.includes("A2 ✗ falsified: Added diagnostic counter"));

  const summaryTinyBudget = await client.callSim({ action: "summary", cwd: project, budget: 10 });
  assert.equal(summaryTinyBudget.isError, false, summaryTinyBudget.text);
  assert.ok(summaryTinyBudget.text.includes("### Evaluated Problems (index)"));
  assert.equal(summaryTinyBudget.text.includes("  - A1 "), false);
  assert.ok(summaryTinyBudget.text.includes("-> `sim show P1`"));

  const summaryNoTagMatch = await client.callSim({ action: "summary", cwd: project, tags: ["nonexistent"] });
  assert.equal(summaryNoTagMatch.isError, false, summaryNoTagMatch.text);
  assert.equal(summaryNoTagMatch.text.includes("Reflections dark"), false);

  // 7. archive -> blocked log -> reopen -> archive -> unarchive
  const arch = await client.callSim({ action: "archive", cwd: project, id: "P1" });
  assert.equal(arch.isError, false, arch.text);
  assert.ok(arch.text.includes("P1: archived"));

  const blocked = await client.callSim({
    action: "log",
    cwd: project,
    id: "P1",
    what: "Retested after refactor",
    observed: "Dark again",
    verdict: "regressed",
  });
  assert.equal(blocked.isError, true);
  assert.match(blocked.text, /P1 is archived.*--reopen/);

  const reopened = await client.callSim({
    action: "log",
    cwd: project,
    id: "P1",
    what: "Retested after refactor",
    observed: "Dark again",
    verdict: "regressed",
    reopen: true,
    reverted: true,
  });
  assert.equal(reopened.isError, false, reopened.text);
  assert.ok(reopened.text.includes("Updated P1 (reopened): attempt 4 regressed (reverted)"));

  await client.callSim({ action: "archive", cwd: project, id: "P1" });
  const findHidden = await client.callSim({ action: "find", cwd: project, query: "reflections" });
  assert.equal(findHidden.isError, false);
  assert.equal(findHidden.text, "No matching problems.");

  const findArchived = await client.callSim({
    action: "find",
    cwd: project,
    query: "reflections",
    include_archived: true,
  });
  assert.equal(findArchived.isError, false);
  assert.ok(findArchived.text.includes("P1 [archived | vulkan, reflections"));

  const unarch = await client.callSim({ action: "unarchive", cwd: project, id: "P1" });
  assert.equal(unarch.isError, false, unarch.text);
  assert.ok(unarch.text.includes("P1: unarchived"));

  // 8. merge, multi-ID show (text + JSON + alias dedup), & import
  await client.callSim({
    action: "log",
    cwd: project,
    name: "Duplicate reflection issue",
    what: "Tried disabling mipmaps",
    observed: "No effect",
    verdict: "falsified",
  });

  // Multi-ID show before merge (2 distinct problems)
  const multiShowText = await client.callSim({ action: "show", cwd: project, id: "P2,P1" });
  assert.equal(multiShowText.isError, false, multiShowText.text);
  assert.ok(multiShowText.text.startsWith("P2 Duplicate reflection issue\n"));
  assert.ok(multiShowText.text.includes("\n\nP1 Reflections dark on case_04\n"));

  const multiShowJson = await client.callSim({ action: "show", cwd: project, id: "P1, P2", json: true });
  assert.equal(multiShowJson.isError, false, multiShowJson.text);
  const multiArr = JSON.parse(multiShowJson.text);
  assert.equal(Array.isArray(multiArr), true);
  assert.deepEqual(
    multiArr.map((x: { id: string }) => x.id),
    ["P1", "P2"],
  );

  const emptyShow = await client.callSim({ action: "show", cwd: project, id: " , " });
  assert.equal(emptyShow.isError, true);

  const merged = await client.callSim({ action: "merge", cwd: project, src: "P2", dst: "P1" });
  assert.equal(merged.isError, false, merged.text);
  assert.ok(merged.text.includes("Merged P2 into P1"));

  // Multi-ID show after merge deduplicates alias P2 -> P1
  const dedupShowText = await client.callSim({ action: "show", cwd: project, id: "P2,P1" });
  assert.equal(dedupShowText.isError, false, dedupShowText.text);
  assert.ok(dedupShowText.text.startsWith("(P2 is an alias of P1)\nP1 Reflections dark on case_04\n"));
  assert.equal(dedupShowText.text.split("P1 Reflections dark on case_04").length - 1, 1);

  const dedupShowJson = await client.callSim({ action: "show", cwd: project, id: "P1,P2", json: true });
  assert.equal(dedupShowJson.isError, false, dedupShowJson.text);
  assert.deepEqual(
    JSON.parse(dedupShowJson.text).map((x: { id: string }) => x.id),
    ["P1"],
  );

  const impDry = await client.callSim({
    action: "import",
    cwd: project,
    dry_run: true,
    archive_resolved: true,
    json: true,
    batch: {
      problems: [
        {
          name: "Imported MCP bug",
          attempts: [{ what: "Fixed timeout", observed: "No flakes", verdict: "fixed" }],
        },
      ],
    },
  });
  assert.equal(impDry.isError, false, impDry.text);
  assert.equal(JSON.parse(impDry.text).dry_run, true);
  assert.equal(JSON.parse(impDry.text).archived_count, 1);

  const impReal = await client.callSim({
    action: "import",
    cwd: project,
    archive_resolved: true,
    batch: {
      problems: [
        {
          name: "Imported MCP bug",
          attempts: [{ what: "Fixed timeout", observed: "No flakes", verdict: "fixed" }],
        },
      ],
    },
  });
  assert.equal(impReal.isError, false, impReal.text);
  assert.equal(impReal.isError, false, impReal.text);
  assert.ok(impReal.text.includes("Imported: 1 created"));

  // 9. check_tools (failing -> documented -> passing; summary omits tools) & sync
  makeTool(project, "inspect.sh", "#!/bin/sh\necho ok\n");
  const badTools = await client.callSim({ action: "check_tools", cwd: project });
  assert.equal(badTools.isError, true);
  assert.ok(badTools.text.includes("[FAIL] tools/inspect.sh: missing .agents/skills/inspect/SKILL.md"));
  const sumUndoc = await client.callSim({ action: "summary", cwd: project });
  assert.equal(sumUndoc.isError, false, sumUndoc.text);
  assert.equal(sumUndoc.text.includes("UNDOCUMENTED"), false);
  assert.equal(sumUndoc.text.includes("tools/inspect.sh"), false);

  makeSkill(project, "inspect", "Inspect build state");
  const goodTools = await client.callSim({ action: "check_tools", cwd: project });
  assert.equal(goodTools.isError, false, goodTools.text);
  assert.ok(goodTools.text.includes("OK: 1 tool(s) documented in tools/."));
  const sumDoc = await client.callSim({ action: "summary", cwd: project });
  assert.equal(sumDoc.isError, false, sumDoc.text);
  assert.equal(sumDoc.text.includes("tools/inspect.sh"), false);

  const synced = await client.callSim({ action: "sync", cwd: project });
  assert.equal(synced.isError, false, synced.text);
  assert.ok(synced.text.includes("AGENTS.md: unchanged"));

  // 10. install_git_hook embeds bundled dist/cli.js fallback and enforces on git commit without global `sim`
  if (gitAvailable()) {
    const hookRes = await client.callSim({ action: "install_git_hook", cwd: project });
    assert.equal(hookRes.isError, false, hookRes.text);
    assert.ok(hookRes.text.includes("pre-commit hook:"));

    const hookPath = path.join(project, ".git", "hooks", "pre-commit");
    const hookBody = fs.readFileSync(hookPath, "utf8");
    assert.ok(hookBody.includes(CLI_DIST), `pre-commit hook must embed bundled dist/cli.js fallback (${CLI_DIST})`);

    // Stage an undocumented tool and run `git commit` with SIM_CLI_PATH unset and no `sim` on PATH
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

  // 11. JSON-RPC & tool error paths
  const unknownMethod = await client.request("nonexistent/method");
  assert.equal(unknownMethod.error?.code, -32601);

  const unknownTool = await client.request("tools/call", { name: "other_tool", arguments: {} });
  assert.equal(unknownTool.error?.code, -32602);

  const unknownAction = await client.callSim({ action: "unknown_action", cwd: project });
  assert.equal(unknownAction.isError, true);
  assert.ok(unknownAction.text.includes("unknown action"));

  client.sendRaw("{not valid json");
  const parseErr = await client.waitForParseError();
  assert.equal(parseErr.error?.code, -32700);
  assert.equal(client.stderr, "");
});

test("stdio MCP server requires cwd, supports batch_path import, staged check_tools, and parallel MCP writers", async (t) => {
  const project = makeTempDir("sim-mcp-edge-");
  t.after(() => rmDir(project));
  copyToyProject(project, true);

  const c1 = new McpStdioClient(project);
  const c2 = new McpStdioClient(REPO);
  t.after(async () => {
    await Promise.all([c1.close(), c2.close()]);
  });

  // MCP enforces cwd deterministically when omitted or blank
  const missingCwd = await c1.callSim({ action: "summary" });
  assert.equal(missingCwd.isError, true);
  assert.match(missingCwd.text, /'cwd' is required/);
  const blankCwd = await c1.callSim({ action: "init", cwd: "   " });
  assert.equal(blankCwd.isError, true);
  assert.match(blankCwd.text, /'cwd' is required/);

  // Uninitialized summary returns isError: true
  const uninit = await c1.callSim({ action: "summary", cwd: project });
  assert.equal(uninit.isError, true);
  assert.match(uninit.text, /run action 'init' first/);

  // Init with explicit cwd
  const initRes = await c1.callSim({ action: "init", cwd: project });
  assert.equal(initRes.isError, false, initRes.text);

  // Host-injected defaultCwd (used by in-process hosts like DSH) allows omitting cwd
  const hostFallback = await executeSimTool({ action: "summary" }, { defaultCwd: project });
  assert.equal(Boolean(hostFallback.isError), false, hostFallback.text);

  // Parallel writes from two independent MCP server processes coordinate via .sim/.lock
  const writes = await Promise.all([
    c1.callSim({ action: "log", cwd: project, name: "Concurrent A", what: "A1", observed: "O1", verdict: "falsified" }),
    c2.callSim({ action: "log", cwd: project, name: "Concurrent B", what: "B1", observed: "O2", verdict: "partial" }),
    c1.callSim({ action: "log", cwd: project, name: "Concurrent C", what: "C1", observed: "O3", verdict: "fixed" }),
    c2.callSim({ action: "log", cwd: project, name: "Concurrent D", what: "D1", observed: "O4", verdict: "regressed" }),
  ]);
  for (const w of writes) {
    assert.equal(w.isError, false, w.text);
  }
  const summary = await c1.callSim({ action: "summary", cwd: project });
  assert.equal(summary.isError, false);
  for (const label of ["Concurrent A", "Concurrent B", "Concurrent C", "Concurrent D"]) {
    assert.ok(summary.text.includes(label), `missing ${label} in summary`);
  }

  // Import via batch_path + validation of neither/both batch & batch_path
  const batchFile = path.join(project, "mcp-batch.json");
  fs.writeFileSync(
    batchFile,
    JSON.stringify({
      problems: [
        {
          name: "From batch_path",
          attempts: [{ what: "Checked config", observed: "Still fails", verdict: "falsified" }],
        },
      ],
    }),
    "utf8",
  );
  const neither = await c1.callSim({ action: "import", cwd: project });
  assert.equal(neither.isError, true);
  const both = await c1.callSim({ action: "import", cwd: project, batch: [], batch_path: "mcp-batch.json" });
  assert.equal(both.isError, true);
  const byPath = await c1.callSim({ action: "import", cwd: project, batch_path: "mcp-batch.json", json: true });
  assert.equal(byPath.isError, false, byPath.text);
  assert.equal(JSON.parse(byPath.text).problems_created, 1);

  // Staged check_tools via MCP with json: true ignores unstaged WIP tool
  if (gitAvailable()) {
    makeTool(project, "unstaged-wip.sh", "#!/bin/sh\necho wip\n");
    const stagedClean = await c1.callSim({ action: "check_tools", cwd: project, staged: true, strict: true, json: true });
    assert.equal(stagedClean.isError, false, stagedClean.text);
    const parsed = JSON.parse(stagedClean.text);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.staged, true);

    // Combining staged + promote fails cleanly
    const badCombo = await c1.callSim({ action: "check_tools", cwd: project, staged: true, promote: true });
    assert.equal(badCombo.isError, true);
    assert.match(badCombo.text, /cannot combine 'promote' with 'staged'/);

    // Finalized draft in .sim/skill-drafts/ is promoted deterministically via check_tools promote: true
    const draftsDir = path.join(project, ".sim", "skill-drafts");
    fs.mkdirSync(draftsDir, { recursive: true });
    fs.writeFileSync(
      path.join(draftsDir, "unstaged-wip.md"),
      "---\nname: unstaged-wip\ndescription: Run WIP helper\n---\n\n# unstaged-wip\n",
      "utf8",
    );
    const promoted = await c1.callSim({ action: "check_tools", cwd: project, promote: true, json: true });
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

  await executeSimTool({ action: "init", cwd: project });

  // Malformed types return isError: true cleanly
  const badFiles = await executeSimTool({
    action: "log",
    cwd: project,
    name: "Bad files",
    what: "w",
    observed: "o",
    verdict: "falsified",
    files: [123],
  });
  assert.equal(badFiles.isError, true);
  assert.match(badFiles.text, /'files' must be a list of strings/);

  const badBudget = await executeSimTool({ action: "summary", cwd: project, budget: 0 });
  assert.equal(badBudget.isError, true);

  // Blank optional id: "" alongside name does not collide; find does not mutate caller's verdicts array
  const blankIdLog = await executeSimTool({
    action: "log",
    cwd: project,
    id: "",
    name: "Blank id test",
    what: "Tested blank id",
    observed: "Worked",
    verdict: "fixed",
  });
  assert.equal(Boolean(blankIdLog.isError), false, blankIdLog.text);

  const verdictsArr = ["fixed"];
  const findRes = await executeSimTool({ action: "find", cwd: project, verdicts: verdictsArr, verdict: "falsified" });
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
        name: "sim",
        arguments: {
          action: "log",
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
  assert.ok(((bigResp.result as { content: Array<{ text: string }> }).content[0].text).includes("Created P2"));

  // Plugin copied into directory with spaces & single quote: install_git_hook embeds working dist/cli.js fallback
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
        params: { name: "sim", arguments: { action: "install_git_hook", cwd: project } },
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

test("MCP init config covers all 8 keys and rejects invalid/misplaced/unknown action keys", async (t) => {
  const project = makeTempDir("sim-mcp-init-keys-");
  t.after(() => rmDir(project));
  copyToyProject(project, true);

  // Non-object config rejected
  for (const badConfig of ["AGENTS.md", ["AGENTS.md"], 42, true]) {
    const res = await executeSimTool({ action: "init", cwd: project, config: badConfig });
    assert.equal(res.isError, true);
    assert.match(res.text, /'config' must be a JSON object/);
  }

  // Unknown keys inside config rejected (including explicit undefined)
  for (const val of [123, undefined]) {
    const res = await executeSimTool({ action: "init", cwd: project, config: { bogus_key: val } });
    assert.equal(res.isError, true);
    assert.match(res.text, /unknown init config key\(s\): bogus_key/);
  }

  // Misplaced flat top-level init keys rejected with clear hint to pass under 'config' (including null/undefined)
  const flatInitCases: Record<string, unknown> = {
    project_name: "demo",
    tools_dir: "scripts",
    skills_dir: "docs/skills",
    tool_gate_mode: "warn",
    summary_budget_chars: 4000,
    vcs_mode: "local",
    sync_targets: ["AGENTS.md"],
    force: true,
  };
  for (const [k, v] of Object.entries(flatInitCases)) {
    const res = await executeSimTool({ action: "init", cwd: project, [k]: v });
    assert.equal(res.isError, true, `expected flat init key '${k}' to be rejected`);
    assert.match(res.text, /pass init option\(s\) under 'config'/);
    assert.ok(res.text.includes(k));
  }
  for (const val of [null, undefined]) {
    const res = await executeSimTool({ action: "init", cwd: project, project_name: val });
    assert.equal(res.isError, true);
    assert.match(res.text, /pass init option\(s\) under 'config': project_name/);
  }

  // Unknown top-level init keys rejected (solo and mixed with misplaced keys)
  const unknownTop = await executeSimTool({ action: "init", cwd: project, bogus: true });
  assert.equal(unknownTop.isError, true);
  assert.match(unknownTop.text, /unknown argument\(s\) for action 'init': bogus/);

  const mixedTop = await executeSimTool({
    action: "init",
    cwd: project,
    project_name: "demo",
    bogus: 1,
  });
  assert.equal(mixedTop.isError, true);
  assert.match(mixedTop.text, /pass init option\(s\) under 'config': project_name/);
  assert.match(mixedTop.text, /unknown argument\(s\) for action 'init': bogus/);

  // Non-string object entries in sync_targets are rejected
  const objTargets = await executeSimTool({
    action: "init",
    cwd: project,
    config: { sync_targets: [{ path: "AGENTS.md", mode: "fenced" }] },
  });
  assert.equal(objTargets.isError, true);
  assert.match(objTargets.text, /relative file path strings/);

  // All 8 config keys applied accurately via config object
  const initAll = await executeSimTool({
    action: "init",
    cwd: project,
    config: {
      project_name: "custom-proj",
      tools_dir: "scripts",
      skills_dir: "docs/skills",
      tool_gate_mode: "warn",
      summary_budget_chars: 8192,
      vcs_mode: "local",
      sync_targets: ["AGENTS.md", "CLAUDE.md"],
      force: false,
    },
  });
  assert.equal(Boolean(initAll.isError), false, initAll.text);
  const cfg1 = JSON.parse(fs.readFileSync(path.join(project, ".sim", "config.json"), "utf8"));
  assert.equal(cfg1.project, "custom-proj");
  assert.equal(cfg1.tools_dir, "scripts");
  assert.equal(cfg1.skills_dir, "docs/skills");
  assert.equal(cfg1.tool_gate_mode, "warn");
  assert.equal(cfg1.summary_budget_chars, 8192);
  assert.equal(cfg1.vcs_mode, "local");
  assert.deepEqual(cfg1.sync_targets, ["AGENTS.md", "CLAUDE.md"]);

  // Log an entry, then re-init with force: true resets config to defaults while keeping ledger
  await executeSimTool({
    action: "log",
    cwd: project,
    name: "Survives force reinit",
    what: "Tested reset",
    observed: "Kept ledger",
    verdict: "fixed",
  });
  const forced = await executeSimTool({
    action: "init",
    cwd: project,
    config: { force: true, project_name: "reset-proj" },
  });
  assert.equal(Boolean(forced.isError), false, forced.text);
  assert.ok(forced.text.includes("kept existing"));
  const cfg2 = JSON.parse(fs.readFileSync(path.join(project, ".sim", "config.json"), "utf8"));
  assert.equal(cfg2.project, "reset-proj");
  assert.equal(cfg2.tools_dir, "tools");
  assert.equal(cfg2.summary_budget_chars, 16000);
  assert.equal(cfg2.vcs_mode, "tracked");

  // check_tools rejects unknown arguments (including null/undefined)
  for (const val of [true, null, undefined]) {
    const badCheckRes = await executeSimTool({ action: "check_tools", cwd: project, bogus: val });
    assert.equal(badCheckRes.isError, true);
    assert.match(badCheckRes.text, /unknown argument\(s\) for action 'check_tools': bogus/);
  }

  // Other actions reject concrete misplaced keys and non-schema null/undefined keys,
  // while tolerating null/undefined on unset schema-defined optional fields from MCP clients.
  const unknownSummaryKey = await executeSimTool({ action: "summary", cwd: project, query: "wrong-action-key" });
  assert.equal(unknownSummaryKey.isError, true);
  assert.match(unknownSummaryKey.text, /unknown argument\(s\) for action 'summary': query/);

  for (const val of [null, undefined]) {
    const bogusSummary = await executeSimTool({ action: "summary", cwd: project, bogus: val });
    assert.equal(bogusSummary.isError, true);
    assert.match(bogusSummary.text, /unknown argument\(s\) for action 'summary': bogus/);
  }

  const allSchemaNulls: Record<string, unknown> = Object.fromEntries(
    Object.keys(SIM_TOOL_INPUT_SCHEMA.properties).map((k) => [k, null]),
  );
  const schemaNullSummary = await executeSimTool({ ...allSchemaNulls, action: "summary", cwd: project });
  assert.equal(Boolean(schemaNullSummary.isError), false, schemaNullSummary.text);

  const schemaNullCheckTools = await executeSimTool({ ...allSchemaNulls, action: "check_tools", cwd: project });
  assert.equal(Boolean(schemaNullCheckTools.isError), false, schemaNullCheckTools.text);

  const schemaNullInit = await executeSimTool({ ...allSchemaNulls, action: "init", cwd: project });
  assert.equal(Boolean(schemaNullInit.isError), false, schemaNullInit.text);

  const schemaUndefSummary = await executeSimTool({ action: "summary", cwd: project, query: undefined });
  assert.equal(Boolean(schemaUndefSummary.isError), false, schemaUndefSummary.text);
});

test("MCP AGENTS.md stays byte-, mtime-, and inode-identical across log/archive/unarchive/merge/import/check_tools/sync", async (t) => {
  const project = makeTempDir("sim-mcp-invariance-");
  t.after(() => rmDir(project));
  copyToyProject(project, true);

  const initRes = await executeSimTool({ action: "init", cwd: project });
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

  // log (create + update)
  const l1 = await executeSimTool({
    action: "log",
    cwd: project,
    name: "MCP cache bug",
    what: "Tried bypass",
    observed: "Still broken",
    verdict: "falsified",
  });
  assert.equal(Boolean(l1.isError), false, l1.text);
  assertAgentsUntouched("log (create)");

  const l2 = await executeSimTool({
    action: "log",
    cwd: project,
    id: "P1",
    what: "Tried key prefix",
    observed: "Partially fixed",
    verdict: "partial",
  });
  assert.equal(Boolean(l2.isError), false, l2.text);
  assertAgentsUntouched("log (update)");

  // archive & unarchive
  assert.equal(Boolean((await executeSimTool({ action: "archive", cwd: project, id: "P1" })).isError), false);
  assertAgentsUntouched("archive");
  assert.equal(Boolean((await executeSimTool({ action: "unarchive", cwd: project, id: "P1" })).isError), false);
  assertAgentsUntouched("unarchive");

  // merge
  await executeSimTool({
    action: "log",
    cwd: project,
    name: "Duplicate MCP cache bug",
    what: "Another check",
    observed: "Same root cause",
    verdict: "falsified",
  });
  assert.equal(Boolean((await executeSimTool({ action: "merge", cwd: project, src: "P2", dst: "P1" })).isError), false);
  assertAgentsUntouched("merge");

  // import
  const imp = await executeSimTool({
    action: "import",
    cwd: project,
    batch: {
      problems: [
        {
          name: "Imported invariance entry",
          attempts: [{ what: "Checked", observed: "Fixed", verdict: "fixed" }],
        },
      ],
    },
  });
  assert.equal(Boolean(imp.isError), false, imp.text);
  assertAgentsUntouched("import");

  // check_tools (failing then passing)
  makeTool(project, "mcp-helper.sh", "#!/bin/sh\necho ok\n");
  const badTools = await executeSimTool({ action: "check_tools", cwd: project });
  assert.equal(badTools.isError, true);
  assertAgentsUntouched("check_tools (failing)");

  makeSkill(project, "mcp-helper", "MCP helper script");
  const goodTools = await executeSimTool({ action: "check_tools", cwd: project });
  assert.equal(Boolean(goodTools.isError), false, goodTools.text);
  assertAgentsUntouched("check_tools (passing)");

  // sync
  const synced = await executeSimTool({ action: "sync", cwd: project });
  assert.equal(Boolean(synced.isError), false, synced.text);
  assert.equal(synced.text.trim(), "AGENTS.md: unchanged");
  assertAgentsUntouched("sync");
});

test("MCP init emits a non-fatal warning when tools_dir has undocumented scripts and no warning when clean", async (t) => {
  // 1. Fresh repo that ALREADY has an undocumented script before first MCP `init`
  const dirty = makeTempDir("sim-mcp-init-dirty-");
  t.after(() => rmDir(dirty));
  copyToyProject(dirty, false);
  makeTool(dirty, "preexisting.sh", "#!/bin/sh\necho hi\n");

  const firstDirtyInit = await executeSimTool({ action: "init", cwd: dirty });
  assert.equal(Boolean(firstDirtyInit.isError), false, firstDirtyInit.text);
  assert.ok(firstDirtyInit.text.includes("Initialized sim-harness"));
  assert.ok(firstDirtyInit.text.includes("warning: Undocumented tool(s) in tools/: preexisting."));

  // Malformed SKILL.md frontmatter still produces a non-fatal warning naming the validation problem
  const badSkillPath = path.join(dirty, ".agents", "skills", "preexisting", "SKILL.md");
  fs.mkdirSync(path.dirname(badSkillPath), { recursive: true });
  fs.writeFileSync(badSkillPath, "---\nname: wrong-name\ndescription: mismatch\n---\n", "utf8");
  const malformedInit = await executeSimTool({ action: "init", cwd: dirty });
  assert.equal(Boolean(malformedInit.isError), false, malformedInit.text);
  assert.ok(malformedInit.text.includes("warning: Undocumented tool(s) in tools/: preexisting (invalid SKILL.md:"));

  // Combined sync failure + undocumented tool: isError is true and BOTH warning and sync error are emitted
  fs.mkdirSync(path.join(dirty, "broken-target"), { recursive: true });
  const combinedFail = await executeSimTool({
    action: "init",
    cwd: dirty,
    config: { sync_targets: ["broken-target"] },
  });
  assert.equal(combinedFail.isError, true);
  assert.ok(combinedFail.text.includes("warning: Undocumented tool(s) in tools/: preexisting (invalid SKILL.md:"));
  assert.ok(combinedFail.text.includes("error: sync failed for broken-target:"));

  // 2. Clean repo (no tools yet): no warning; then add tool -> warn; disable -> silent; document -> silent
  const project = makeTempDir("sim-mcp-init-tools-");
  t.after(() => rmDir(project));
  copyToyProject(project, false);

  const cleanInit = await executeSimTool({ action: "init", cwd: project });
  assert.equal(Boolean(cleanInit.isError), false, cleanInit.text);
  assert.equal(cleanInit.text.includes("warning:"), false);

  makeTool(project, "audit-helper.sh", "#!/bin/sh\necho hi\n");
  const warnInit = await executeSimTool({ action: "init", cwd: project });
  assert.equal(Boolean(warnInit.isError), false, warnInit.text);
  assert.ok(warnInit.text.includes("Reconfigured sim-harness"));
  assert.ok(warnInit.text.includes("warning: Undocumented tool(s) in tools/: audit-helper."));

  // Disabling tools_dir omits the tool warning
  const disabledInit = await executeSimTool({ action: "init", cwd: project, config: { tools_dir: "" } });
  assert.equal(Boolean(disabledInit.isError), false, disabledInit.text);
  assert.equal(disabledInit.text.includes("Undocumented tool"), false);

  // Documenting the script and re-enabling tools_dir clears the warning
  makeSkill(project, "audit-helper", "Audit helper");
  const docInit = await executeSimTool({ action: "init", cwd: project, config: { tools_dir: "tools" } });
  assert.equal(Boolean(docInit.isError), false, docInit.text);
  assert.equal(docInit.text.includes("warning:"), false);
});
