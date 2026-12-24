import * as assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { VERSION } from "../src/config.js";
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
import { McpStdioClient, recordDirect, recordViaClient } from "./mcp-helpers.js";

test("stdio MCP server handles initialize, tools/list (9 focused tools), and full workflow via explicit cwd", async (t) => {
  const project = makeTempDir("sim-mcp-");
  copyToyProject(project, true);

  // Spawn server with process cwd = REPO (plugin dir), NOT the target project
  const client = new McpStdioClient(REPO);
  t.after(async () => {
    await client.close();
    rmDir(project);
  });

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
  assert.equal(initResult.serverInfo.version, VERSION);

  client.notify("notifications/initialized");
  const pingRpc = await client.request("ping");
  assert.deepEqual(pingRpc.result, {});

  // 2. tools/list exposes all 9 focused tools with strict typed schemas & required `cwd`
  const listRpc = await client.request("tools/list");
  assert.equal(listRpc.error, undefined);
  const tools = (listRpc.result as { tools: McpToolDefinition[] }).tools;
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [...SIM_TOOL_NAMES],
  );
  assert.equal(tools.length, 9);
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
  const checkToolsSchema = tools.find((tool) => tool.name === "check_tools");
  assert.ok(checkToolsSchema && "promote" in checkToolsSchema.inputSchema.properties && "dismiss" in checkToolsSchema.inputSchema.properties);
  const recordSchema = tools.find((tool) => tool.name === "record");
  assert.ok(recordSchema && "promote" in recordSchema.inputSchema.properties && "dismiss" in recordSchema.inputSchema.properties);

  // 3. init against temp project passed via `cwd` (including flat options + unknown-key rejection)
  const badInitKey = await client.callTool("init", { cwd: project, toolsDir: "scripts" });
  assert.equal(badInitKey.isError, true);
  assert.match(badInitKey.text, /unknown argument\(s\) for tool 'init': toolsDir/);

  const initTool = await client.callTool("init", { cwd: project });
  assert.equal(initTool.isError, false, initTool.text);
  assert.ok(initTool.text.includes("Initialized sim-harness"));
  const cfg = JSON.parse(fs.readFileSync(path.join(project, ".sim", "config.json"), "utf8"));
  assert.equal(cfg.summary_budget_chars, 16000);
  assert.equal("project" in cfg, false);

  // 4. queue -> promote: falsified defaults reverted=true; reverted=false overrides; partial/fixed default reverted=false
  const l1 = await recordViaClient(client, {
    cwd: project,
    name: "Reflections dark on case_04",
    what: "Flipped projection Y suspecting missing Vulkan viewport Y-flip",
    observed: "Geometry inverted; brightness unchanged",
    verdict: "falsified",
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

  // 5. find(id: ...) verifies reverted flags and optional predicted; rejects combining id with search filters
  const showText = await client.callTool("find", { cwd: path.join(project, "src"), id: "p1" });
  assert.equal(showText.isError, false, showText.text);
  assert.ok(showText.text.includes("#1 falsified (reverted)"));
  assert.ok(showText.text.includes("#2 falsified —"));
  assert.ok(showText.text.includes("predicted: Draw count is zero"));
  assert.ok(showText.text.includes("#3 fixed —"));

  const badFindCombo = await client.callTool("find", { cwd: project, id: "P1", query: "reflection" });
  assert.equal(badFindCombo.isError, true);
  assert.match(badFindCombo.text, /cannot combine 'id' lookup with/);

  // 6. summary (full, binary 1-line index overflow via summary_budget_chars, and rejection of removed tags param)
  const summary = await client.callTool("summary", { cwd: project });
  assert.equal(summary.isError, false, summary.text);
  assert.ok(summary.text.includes("How to use these entries:"));
  assert.ok(summary.text.includes("**P1** [2 falsified, 1 fixed]: Reflections dark on case_04"));
  assert.ok(summary.text.includes("A1 ✗ falsified (reverted): Flipped projection Y"));
  assert.ok(summary.text.includes("A2 ✗ falsified: Added diagnostic counter"));

  await client.callTool("init", { cwd: project, summary_budget_chars: 10 });
  const summaryTinyBudget = await client.callTool("summary", { cwd: project });
  assert.equal(summaryTinyBudget.isError, false, summaryTinyBudget.text);
  assert.ok(summaryTinyBudget.text.includes("### Problem Index"));
  assert.equal(summaryTinyBudget.text.includes("  - A1 "), false);
  assert.ok(summaryTinyBudget.text.includes("-> `sim find --id P1`"));
  await client.callTool("init", { cwd: project, summary_budget_chars: 16000 });

  for (const [toolName, args] of [
    ["summary", { cwd: project, tags: ["vulkan"] }],
    ["find", { cwd: project, tags: ["vulkan"] }],
    ["record", { cwd: project, name: "Tagged", what: "w", tags: ["vulkan"] }],
    ["consolidate", { cwd: project, sources: ["P1"], name: "Tagged", tags: ["vulkan"] }],
  ] as const) {
    const rejected = await client.callTool(toolName, args);
    assert.equal(rejected.isError, true, `${toolName} must reject removed tags argument`);
    assert.match(rejected.text, /unknown argument\(s\).*tags/);
  }

  // 7. archive -> blocked promote -> unarchive -> promote -> archive/unarchive
  const arch = await client.callTool("archive", { cwd: project, id: "P1" });
  assert.equal(arch.isError, false, arch.text);
  assert.ok(arch.text.includes("P1: archived"));

  const qReopen = await client.callTool("record", {
    cwd: project,
    id: "P1",
    what: "Retested after refactor",
    observed: "Dark again",
    verdict: "regressed",
    reverted: true,
  });
  assert.equal(qReopen.isError, false, qReopen.text);

  const blocked = await client.callTool("record", { cwd: project, id: "Q1", promote: true });
  assert.equal(blocked.isError, true);
  assert.match(blocked.text, /P1 is archived.*unarchive/);

  const unarchForPromo = await client.callTool("archive", { cwd: project, id: "P1", archived: false });
  assert.equal(unarchForPromo.isError, false, unarchForPromo.text);
  const afterUnarch = await client.callTool("record", { cwd: project, id: "Q1", promote: true });
  assert.equal(afterUnarch.isError, false, afterUnarch.text);
  assert.ok(afterUnarch.text.includes("Promoted Q1 -> Updated P1: attempt 4 regressed (reverted)"));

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
  assert.ok(findArchived.text.includes("P1 [archived | 2 falsified, 1 regressed, 1 fixed]:"));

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

  const emptyShow = await client.callTool("find", { cwd: project, id: " , " });
  assert.equal(emptyShow.isError, true);

  const consolidated = await client.callTool("consolidate", {
    cwd: project,
    sources: ["P1", "P2"],
    name: "Vulkan reflection targets default to UNORM",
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
  const showHist = await client.callTool("find", { cwd: project, id: "P4" });
  assert.ok(showHist.text.includes("2025-05-01T12:00:00Z"));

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
  assert.ok(goodTools.text.includes("OK: 1 tool documented in tools/."));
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

  // 11. JSON-RPC error paths (including removed log / show / queue / promote tools)
  const unknownMethod = await client.request("nonexistent/method");
  assert.equal(unknownMethod.error?.code, -32601);

  for (const removedName of ["sim", "log", "show", "queue", "promote"]) {
    const unknownTool = await client.request("tools/call", { name: removedName, arguments: {} });
    assert.equal(unknownTool.error?.code, -32602);
  }

  client.sendRaw("{not valid json");
  const parseErr = await client.waitForParseError();
  assert.equal(parseErr.error?.code, -32700);
  assert.equal(client.stderr, "");
});

test("stdio MCP server requires cwd, supports queue/promote/dismiss, check_tools/promote skills, and coordinates parallel writers", async (t) => {
  const project = makeTempDir("sim-mcp-edge-");
  copyToyProject(project, true);

  const c1 = new McpStdioClient(project);
  const c2 = new McpStdioClient(REPO);
  t.after(async () => {
    await Promise.all([c1.close(), c2.close()]);
    rmDir(project);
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

  // Parallel record (stage + promote) from two independent MCP server processes coordinate via .sim/.lock
  const queuedWrites = await Promise.all([
    c1.callTool("record", { cwd: project, name: "Concurrent A", what: "A1", observed: "O1", verdict: "falsified" }),
    c2.callTool("record", { cwd: project, name: "Concurrent B", what: "B1", observed: "O2", verdict: "partial" }),
    c1.callTool("record", { cwd: project, name: "Concurrent C", what: "C1", observed: "O3", verdict: "fixed" }),
    c2.callTool("record", { cwd: project, name: "Concurrent D", what: "D1", observed: "O4", verdict: "regressed" }),
  ]);
  const qids = queuedWrites.map((w) => {
    assert.equal(w.isError, false, w.text);
    const m = w.text.match(/Queued (Q\d+)/);
    assert.ok(m, w.text);
    return m[1];
  });
  assert.equal(new Set(qids).size, 4);
  const promotedWrites = await Promise.all(
    qids.map((qid, i) => (i % 2 === 0 ? c1 : c2).callTool("record", { cwd: project, id: qid, promote: true })),
  );
  for (const pRes of promotedWrites) {
    assert.equal(pRes.isError, false, pRes.text);
  }
  const summary = await c1.callTool("summary", { cwd: project });
  assert.equal(summary.isError, false);
  for (const label of ["Concurrent A", "Concurrent B", "Concurrent C", "Concurrent D"]) {
    assert.ok(summary.text.includes(label), `missing ${label} in summary`);
  }

  // Stage candidate attempts (one awaiting feedback, one pre-tested by worker) -> find(id) -> promote / dismiss
  const q1 = await c1.callTool("record", {
    cwd: project,
    name: "Delayed feedback experiment",
    what: "Tweaked shader pipeline layout",
    predicted: "Fixes dark specular on hardware",
    files: ["src/app.py"],
  });
  assert.equal(q1.isError, false, q1.text);
  assert.ok(q1.text.includes("Queued Q1 (new: Delayed feedback experiment | awaiting feedback)"));

  const q2 = await c2.callTool("record", {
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

  // Bare Q# without action fails; new-attempt-only keys on Q# fail; promoting Q1 without observed/verdict fails
  const bareQ = await c1.callTool("record", { cwd: project, id: "Q1" });
  assert.equal(bareQ.isError, true);
  assert.match(bareQ.text, /'promote: true', 'dismiss: true', or 'continue: true'/);

  const badKeyOnQ = await c1.callTool("record", { cwd: project, id: "Q1", promote: true, what: "not allowed" });
  assert.equal(badKeyOnQ.isError, true);
  assert.match(badKeyOnQ.text, /cannot pass 'what'/);

  const promoteIncomplete = await c1.callTool("record", { cwd: project, id: "Q1", promote: true });
  assert.equal(promoteIncomplete.isError, true);
  assert.match(promoteIncomplete.text, /'observed' is required to promote Q1/);

  const promoteQ1 = await c1.callTool("record", {
    cwd: project,
    id: "Q1",
    promote: true,
    observed: "Verified on Linux RTX hardware",
    verdict: "fixed",
  });
  assert.equal(promoteQ1.isError, false, promoteQ1.text);
  assert.ok(promoteQ1.text.includes("Promoted Q1 -> Created P5: attempt 1 fixed"));

  // Dismissing Q2 removes it cleanly without touching ledger.json, and deletes empty .sim/queue.json
  const dismissQ2 = await c1.callTool("record", { cwd: project, id: "Q2", dismiss: true });
  assert.equal(dismissQ2.isError, false, dismissQ2.text);
  assert.equal(dismissQ2.text, "Dismissed Q2");
  assert.equal(fs.existsSync(path.join(project, ".sim", "queue.json")), false);

  // check_tools validates tools/skills and promotes/dismisses drafts cleanly
  if (gitAvailable()) {
    makeTool(project, "unstaged-wip.sh", "#!/bin/sh\necho wip\n");
    const badCombo = await c1.callTool("check_tools", { cwd: project, promote: true, dismiss: true });
    assert.equal(badCombo.isError, true);
    assert.match(badCombo.text, /cannot combine 'promote: true' with 'dismiss: true'/);

    const draftsDir = path.join(project, ".sim", "skill-drafts");
    fs.mkdirSync(draftsDir, { recursive: true });
    fs.writeFileSync(
      path.join(draftsDir, "unstaged-wip.md"),
      "---\nname: unstaged-wip\ndescription: Run WIP helper\n---\n\n# unstaged-wip\n",
      "utf8",
    );
    const promoted = await c1.callTool("check_tools", { cwd: project, promote: true });
    assert.equal(promoted.isError, false, promoted.text);
    assert.ok(promoted.text.includes("Promoted .sim/skill-drafts/unstaged-wip.md"));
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
  const badFiles = await executeSimTool("record", {
    cwd: project,
    name: "Bad files",
    what: "w",
    observed: "o",
    verdict: "falsified",
    files: [123],
  });
  assert.equal(badFiles.isError, true);
  assert.match(badFiles.text, /'files' must be a list of strings/);

  const badBudget = await executeSimTool("init", { cwd: project, summary_budget_chars: 0 });
  assert.equal(badBudget.isError, true);

  // Passing both unknown id and name reports mutual exclusion before problem lookup
  const bothIdAndName = await executeSimTool("record", {
    cwd: project,
    id: "P999",
    name: "Should report mutual exclusion",
    what: "Tested both id and name",
  });
  assert.equal(bothIdAndName.isError, true);
  assert.match(bothIdAndName.text, /pass either 'id' or 'name', not both/);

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
        name: "record",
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
  const bigPromo = await executeSimTool("record", { cwd: project, id: "Q1", promote: true });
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

test("MCP record surfaces non-blocking hygiene warnings across stage, 1-step promote, and Q# promote while staying silent on clean inputs", async (t) => {
  const project = makeTempDir("sim-mcp-hygiene-");
  t.after(() => rmDir(project));
  copyToyProject(project, true);

  const initRes = await executeSimTool("init", { cwd: project });
  assert.equal(Boolean(initRes.isError), false, initRes.text);

  // Schema guidance mentions root-cause scoping and separate falsified attempts
  const recordSchema = SIM_TOOL_DEFINITIONS.find((d) => d.name === "record");
  assert.ok(recordSchema?.description.includes("one specific root cause per P#"));
  assert.ok(recordSchema?.description.includes("verdict='falsified'"));

  // Clean 1-step records emit zero warnings up through 8 attempts (existing 0..7)
  for (let i = 0; i < 8; i++) {
    const res = await executeSimTool("record", {
      cwd: project,
      ...(i === 0 ? { name: "Specific Vulkan barrier hazard" } : { id: "P1" }),
      what: `Adjusted barrier stage mask step ${i}`,
      observed: `Hazard validation step ${i} checked`,
      verdict: i === 7 ? "fixed" : "partial",
      promote: true,
    });
    assert.equal(Boolean(res.isError), false, res.text);
    assert.equal(res.text.includes("warning:"), false, `attempt ${i + 1} should be warning-free: ${res.text}`);
  }

  // Attempt 9 on P1 emits high-attempt warning on stage (Mode 1) AND on 1-step promote (Mode 2, deduplicated)
  const stageHigh = await executeSimTool("record", {
    cwd: project,
    id: "P1",
    what: "Added secondary memory barrier",
  });
  assert.equal(Boolean(stageHigh.isError), false, stageHigh.text);
  assert.match(stageHigh.text, /warning: P1 already has 8 attempts/);
  await executeSimTool("record", { cwd: project, id: "Q1", dismiss: true });

  const oneStepHigh = await executeSimTool("record", {
    cwd: project,
    id: "P1",
    what: "Wave 3: first tried fence wait, then added barrier",
    observed: "Fence wait did not fix it; barrier fixed hazard",
    verdict: "fixed",
    promote: true,
  });
  assert.equal(Boolean(oneStepHigh.isError), false, oneStepHigh.text);
  const warningLines = oneStepHigh.text.split("\n").filter((l) => l.startsWith("warning: "));
  assert.equal(warningLines.length, 3, `expected 3 deduplicated warnings, got:\n${oneStepHigh.text}`);
  assert.ok(warningLines.some((l) => l.includes("P1 already has 8 attempts")));
  assert.ok(warningLines.some((l) => l.includes("wave/milestone changelog prefix")));
  assert.ok(warningLines.some((l) => l.includes("verdict='falsified'")));

  // Stage awaiting feedback (no buried-falsified warning yet) -> Mode 3 Q# promote emits buried-falsified warning
  const qWave = await executeSimTool("record", {
    cwd: project,
    name: "Sprint 2: cache fixes",
    what: "Initially tried TTL tweak, then rebuilt key",
  });
  assert.equal(Boolean(qWave.isError), false, qWave.text);
  assert.match(qWave.text, /warning: 'name' starts with a wave\/milestone changelog prefix/);
  assert.equal(qWave.text.includes("verdict='falsified'"), false);

  const promoWave = await executeSimTool("record", {
    cwd: project,
    id: "Q1",
    observed: "Key rebuild passed tests",
    verdict: "fixed",
    promote: true,
  });
  assert.equal(Boolean(promoWave.isError), false, promoWave.text);
  assert.match(promoWave.text, /warning: 'name' starts with a wave\/milestone changelog prefix/);
  assert.match(promoWave.text, /warning: 'fixed' attempt mentions a reverted or failed earlier try/);

  // Standalone falsified attempt stays completely warning-free
  const cleanFalsified = await executeSimTool("record", {
    cwd: project,
    name: "Stale index lookup on reload",
    what: "First tried invalidating reader map (reverted)",
    observed: "Did not fix reload race; dead end",
    verdict: "falsified",
    promote: true,
  });
  assert.equal(Boolean(cleanFalsified.isError), false, cleanFalsified.text);
  assert.equal(cleanFalsified.text.includes("warning:"), false, cleanFalsified.text);
});
