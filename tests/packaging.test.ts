import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import {
  apply,
  inject,
  mcpServerConfig,
  mcpServerPath,
  name as pluginName,
  skillsRoot,
  tokenizeArgs,
  type DshCommandDefinition,
  type DshToolDefinition,
  type McpServerConfig,
} from "../src/index.js";
import { validateSkill } from "../src/tool-gate.js";
import { CLI_DIST, copyToyProject, makeTempDir, MCP_DIST, REPO, rmDir } from "./helpers.js";

const ALLOWED_MANIFEST_KEYS = new Set(["name", "displayName", "description", "version", "suggestedPrompts", "logo"]);

test("root plugin.json and mcp_config.json satisfy strict manifest contract", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, "plugin.json"), "utf8")) as Record<string, unknown>;
  for (const key of Object.keys(manifest)) {
    assert.ok(ALLOWED_MANIFEST_KEYS.has(key), `unexpected plugin.json key: ${key}`);
  }
  assert.equal(manifest.name, "sim-harness");
  assert.equal(manifest.displayName, "SIM Harness");
  assert.equal(manifest.version, "1.0.0");
  assert.ok(Array.isArray(manifest.suggestedPrompts));
  assert.ok(manifest.suggestedPrompts.length >= 1 && manifest.suggestedPrompts.length <= 3);
  assert.ok(
    (manifest.suggestedPrompts[0] as string).includes("/sim init") &&
      (manifest.suggestedPrompts[0] as string).includes("onboard"),
    `suggestedPrompts[0] should describe unified /sim init: ${String(manifest.suggestedPrompts[0])}`,
  );
  for (const prompt of manifest.suggestedPrompts as string[]) {
    assert.equal(prompt.includes("/sim onboard"), false, `suggestedPrompts should not reference /sim onboard: ${prompt}`);
  }

  const mcpCfgPath = path.join(REPO, "mcp_config.json");
  assert.ok(fs.existsSync(mcpCfgPath), "mcp_config.json must exist at repo root");
  const mcpCfg = JSON.parse(fs.readFileSync(mcpCfgPath, "utf8")) as {
    mcpServers?: Record<string, { command?: string; args?: string[] }>;
  };
  const srv = mcpCfg.mcpServers?.["sim-harness"];
  assert.ok(srv, 'mcp_config.json must declare server key "sim-harness"');
  assert.equal(srv.command, "node");
  assert.deepEqual(srv.args, ["${PLUGIN_ROOT}/dist/mcp.js"]);
  const resolvedEntry = path.resolve(srv.args[0].replace("${PLUGIN_ROOT}", REPO));
  assert.equal(resolvedEntry, MCP_DIST);
});

test("root package.json has zero runtime deps, sim bin, mcp_config.json in files, and DSH/Cordis metadata", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8")) as Record<string, unknown>;
  assert.equal(pkg.name, "sim-harness");
  assert.equal(pkg.version, "1.0.0");
  assert.equal(pkg.type, "module");
  assert.deepEqual(pkg.bin, { sim: "./dist/cli.js" });
  const deps = (pkg.dependencies as Record<string, string> | undefined) ?? {};
  assert.deepEqual(deps, {}, "runtime dependencies must be empty");

  const files = pkg.files as string[] | undefined;
  assert.ok(Array.isArray(files) && files.includes("mcp_config.json"), 'package.json "files" must include mcp_config.json');

  const dsh = pkg.dsh as { bundle?: { patch?: string }; skills?: string[] } | undefined;
  assert.equal(dsh?.bundle?.patch, "./cordis.patch.yml");
  assert.ok(Array.isArray(dsh?.skills) && dsh.skills.includes("./skills"));
  assert.ok(fs.existsSync(path.join(REPO, "cordis.patch.yml")));
  assert.ok(fs.readFileSync(path.join(REPO, "cordis.patch.yml"), "utf8").includes("sim-harness"));

  const cordis = pkg.cordis as { plugin?: string } | undefined;
  assert.equal(cordis?.plugin, "./dist/index.js");
});

test("dist/ contains clean zero-dependency ESM output and executable cli.js and mcp.js", () => {
  for (const binFile of [CLI_DIST, MCP_DIST]) {
    assert.ok(fs.existsSync(binFile), `${path.basename(binFile)} must be built`);
    const text = fs.readFileSync(binFile, "utf8");
    assert.ok(text.startsWith("#!/usr/bin/env node\n"), `${path.basename(binFile)} must have node shebang`);
    assert.ok((fs.statSync(binFile).mode & 0o111) !== 0, `${path.basename(binFile)} must be executable`);
  }

  const distFiles = fs.readdirSync(path.join(REPO, "dist")).filter((f) => f.endsWith(".js"));
  assert.ok(distFiles.length >= 6);
  const importRe = /\b(?:import|export)\b[^"']*?\bfrom\s+["']([^"']+)["']/g;
  for (const file of distFiles) {
    const content = fs.readFileSync(path.join(REPO, "dist", file), "utf8");
    for (const m of content.matchAll(importRe)) {
      const spec = m[1];
      assert.ok(
        spec.startsWith("node:") || spec.startsWith("./") || spec.startsWith("../"),
        `${file} imports non-builtin runtime module: ${spec}`,
      );
    }
  }
});

test("skills/sim/SKILL.md validates and documents native sim MCP tool + CLI", () => {
  const skillPath = path.join(REPO, "skills", "sim", "SKILL.md");
  const res = validateSkill(skillPath, "sim");
  assert.equal(res.ok, true, res.problem);
  assert.ok(res.description.length <= 1024);
  assert.ok(res.description.includes("sim") && res.description.includes("summary"));

  const body = fs.readFileSync(skillPath, "utf8");
  assert.ok(body.includes("MCP tool"));
  assert.ok(body.includes("## /sim init"));
  const initSectionStart = body.indexOf("## /sim init");
  const nextSectionIdx = body.indexOf("\n## ", initSectionStart + 1);
  const initSection = nextSectionIdx === -1 ? body.slice(initSectionStart) : body.slice(initSectionStart, nextSectionIdx);
  assert.ok(initSection.includes("import"), "## /sim init should document import");
  assert.ok(initSection.includes("dry_run"), "## /sim init should document dry_run");
  assert.ok(initSection.includes("check_tools"), "## /sim init should document check_tools");
  assert.equal(body.includes("/sim onboard"), false, "SKILL.md should not reference /sim onboard");
  assert.equal(res.description.includes("/sim onboard"), false, "SKILL.md description should not reference /sim onboard");
  assert.equal(body.includes("Registered Tools"), false, "SKILL.md should not reference Registered Tools");
  const checkSectionStart = body.indexOf("## /sim check");
  assert.ok(checkSectionStart !== -1, "SKILL.md should document ## /sim check");
  const checkSection = body.slice(checkSectionStart);
  assert.ok(
    checkSection.includes("available skills") && checkSection.includes("tools_dir"),
    "## /sim check should refer to available skills and tools_dir",
  );
  assert.ok(
    checkSection.includes("prefix cache") && checkSection.includes("wave boundary"),
    "## /sim check should document deferred SKILL.md updates for prompt-cache preservation",
  );
  assert.equal(body.includes(":fenced"), false, "SKILL.md should not reference :fenced mode");
  assert.equal(body.includes("AGENTS.md:fenced"), false, "SKILL.md should not reference AGENTS.md:fenced");
  assert.ok(body.includes("sim show P1 P3"));
  assert.ok(body.includes("sim import"));
  assert.ok(body.includes("sim install-git-hook"));
  assert.ok(body.includes("sim check-tools --staged"));
  assert.ok(body.includes("--reopen"));
  assert.ok(body.includes("--no-reverted"));
  assert.ok(body.includes("16000"));
  assert.ok(body.includes("budget"));
  assert.ok(body.includes("--strict"));
  assert.ok(body.includes("--json"));
  assert.ok(body.includes("dist/cli.js"));
});

test("Cordis/DSH apply() registers skills, sim tool, /sim command, and MCP fallback safely", async (t) => {
  assert.equal(pluginName, "sim-harness");
  assert.deepEqual(inject.optional, ["skills", "tools", "commands", "mcp"]);
  assert.ok(fs.existsSync(path.join(skillsRoot(), "sim", "SKILL.md")));
  assert.equal(mcpServerPath(), MCP_DIST);
  assert.deepEqual(mcpServerConfig(), {
    serverName: "sim-harness",
    transport: "stdio",
    command: "node",
    args: [MCP_DIST],
  });

  // Tokenizer edge cases (POSIX single-quote literal + double-quote escapes)
  assert.deepEqual(tokenizeArgs(`log --name "My bug" --what 'literal \\\\ slash' --observed "saw \\"err\\""`), [
    "log",
    "--name",
    "My bug",
    "--what",
    "literal \\\\ slash",
    "--observed",
    'saw "err"',
  ]);
  assert.throws(() => tokenizeArgs(`log --name "unterminated`), /unterminated/);

  const addedSkills: string[] = [];
  const registeredTools: DshToolDefinition[] = [];
  const registeredCommands: DshCommandDefinition[] = [];
  const registeredMcp: McpServerConfig[] = [];

  apply({
    skills: { addDir: (d) => addedSkills.push(d) },
    tools: { register: (tool) => registeredTools.push(tool) },
    commands: { register: (cmd) => registeredCommands.push(cmd) },
    mcp: { register: (srv) => registeredMcp.push(srv) },
  });

  assert.deepEqual(addedSkills, [skillsRoot()]);
  assert.equal(registeredTools.length, 1);
  assert.equal(registeredTools[0].name, "sim");
  assert.equal(registeredCommands.length, 1);
  assert.equal(registeredCommands[0].name, "sim");
  // When ctx.tools is present, ctx.mcp is skipped to avoid duplicate tool registration
  assert.equal(registeredMcp.length, 0);

  // When ctx.tools is absent, ctx.mcp registers the stdio server config
  apply({ mcp: { addServer: (srv) => registeredMcp.push(srv) } });
  assert.equal(registeredMcp.length, 1);
  assert.equal(registeredMcp[0].serverName, "sim-harness");

  // If ctx.tools.register throws (e.g. strict host brand), apply() falls back to ctx.mcp and still registers ctx.commands
  const fallbackMcp: McpServerConfig[] = [];
  const fallbackCmds: DshCommandDefinition[] = [];
  apply({
    tools: {
      register: () => {
        throw new Error("host requires branded defineTool");
      },
    },
    mcp: { register: (srv) => fallbackMcp.push(srv) },
    commands: { register: (cmd) => fallbackCmds.push(cmd) },
  });
  assert.equal(fallbackMcp.length, 1);
  assert.equal(fallbackCmds.length, 1);

  // Every DSH tool parameter has a valid type and every array parameter includes items
  assert.equal("focus" in registeredTools[0].parameters, false, "DSH tool must not expose removed 'focus' param");
  for (const [key, param] of Object.entries(registeredTools[0].parameters)) {
    assert.ok(typeof param.type === "string" && param.type.length > 0, `DSH param '${key}' missing type`);
    if (param.type === "array") {
      assert.ok(param.items && typeof param.items === "object", `DSH array param '${key}' missing items`);
    }
  }

  // Exercise registered DSH tool and /sim command against a real temp project
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  copyToyProject(dir, false);

  const simCmd = registeredCommands[0];
  const simTool = registeredTools[0];

  // Uninitialized `/sim` falls back to help
  const helpRes = await simCmd.handler({ rawInput: "", cwd: dir });
  assert.equal(helpRes.kind, "success");
  assert.ok(helpRes.text.includes("Usage: sim"));

  // Initialize via `/sim init`
  const initRes = await simCmd.handler({ rawInput: "init", cwd: dir });
  assert.equal(initRes.kind, "success", initRes.text);
  assert.ok(initRes.text.includes("Initialized sim-harness"));

  // Log via DSH `sim` tool (inheriting cwd from exec)
  const logOut = await simTool.execute(
    {
      action: "log",
      name: "DSH tool bug",
      what: "Tested via DSH ctx.tools",
      observed: "Still broken",
      verdict: "falsified",
    },
    { cwd: dir },
  );
  assert.ok(logOut.includes("Created P1: attempt 1 falsified (reverted)"));

  // Empty `/sim` inside initialized project prints summary
  const sumRes = await simCmd.handler({ rawInput: "", cwd: dir });
  assert.equal(sumRes.kind, "success");
  assert.ok(sumRes.text.includes("DSH tool bug"));

  // Quoted args in `/sim log`
  const cmdLogRes = await simCmd.handler({
    rawInput: 'log --id P1 --what "Fixed via DSH command" --observed "All tests pass" --verdict fixed',
    cwd: dir,
  });
  assert.equal(cmdLogRes.kind, "success", cmdLogRes.text);
  assert.ok(cmdLogRes.text.includes("Updated P1: attempt 2 fixed"));

  // Invalid `/sim` command returns kind: "error", and stdin `-` fails cleanly without blocking
  const badRes = await simCmd.handler({ rawInput: "rule-out P1 nope", cwd: dir });
  assert.equal(badRes.kind, "error");
  const stdinImportRes = await simCmd.handler({ rawInput: "import -", cwd: dir });
  assert.equal(stdinImportRes.kind, "error");
  assert.match(stdinImportRes.text, /stdin.*not supported/);

  // DSH tool also inherits cwd from exec.agent.cwd
  const agentCwdSummary = await simTool.execute({ action: "summary" }, { agent: { cwd: dir } });
  assert.ok(agentCwdSummary.includes("DSH tool bug"));

  apply(undefined); // safe no-op
});

test("agy plugin validate --strict . passes with zero errors and warnings (skills 1, mcpServers 1)", (t) => {
  const probe = spawnSync("agy", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) {
    t.skip("agy CLI not installed");
    return;
  }
  const res = spawnSync("agy", ["plugin", "validate", "--strict", "--json", "."], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(res.status, 0, `agy plugin validate failed:\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  const parsed = JSON.parse(res.stdout) as { components?: { skills?: number; mcpServers?: number } };
  assert.equal(parsed.components?.skills, 1);
  assert.equal(parsed.components?.mcpServers, 1);
});
