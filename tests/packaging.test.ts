import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import {
  apply,
  BUNDLED_SKILL_RANK,
  inject,
  mcpServerPath,
  name as pluginName,
  skillsRoot,
  type DshSkillProvider,
  type DshToolDefinition,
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
    (manifest.suggestedPrompts[0] as string).includes("/sim") &&
      (manifest.suggestedPrompts[0] as string).includes("onboard"),
    `suggestedPrompts[0] should describe /sim onboarding: ${String(manifest.suggestedPrompts[0])}`,
  );
  for (const prompt of manifest.suggestedPrompts as string[]) {
    for (const fakeSub of ["/sim init", "/sim log", "/sim check"]) {
      assert.equal(prompt.includes(fakeSub), false, `suggestedPrompts must not claim '${fakeSub}'`);
    }
  }

  const mcpCfgPath = path.join(REPO, "mcp_config.json");
  assert.ok(fs.existsSync(mcpCfgPath), "mcp_config.json must exist at repo root");
  const mcpCfg = JSON.parse(fs.readFileSync(mcpCfgPath, "utf8")) as {
    mcpServers?: Record<string, { command?: string; args?: string[] }>;
  };
  const srv = mcpCfg.mcpServers?.mcp;
  assert.ok(srv, 'mcp_config.json must declare server key "mcp"');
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

  const dsh = pkg.dsh as { bundle?: { patch?: string }; skills?: unknown } | undefined;
  assert.equal(dsh?.bundle?.patch, "./cordis.patch.yml");
  assert.equal("skills" in (dsh ?? {}), false, "dsh.skills is unrecognized and must not be set");
  assert.equal(pkg.cordis, undefined, "cordis manifest key is unrecognized and must not be set");

  const exportsMap = pkg.exports as Record<string, unknown> | undefined;
  assert.equal(exportsMap?.["./cordis.patch.yml"], "./cordis.patch.yml");
  assert.equal(exportsMap?.["./package.json"], "./package.json");

  assert.ok(fs.existsSync(path.join(REPO, "cordis.patch.yml")));
  assert.ok(fs.readFileSync(path.join(REPO, "cordis.patch.yml"), "utf8").includes("sim-harness"));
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
  assert.ok(body.includes("## /sim — Project Onboarding"));
  const onboardingStart = body.indexOf("## /sim — Project Onboarding");
  const nextSectionIdx = body.indexOf("\n## ", onboardingStart + 1);
  const onboardingSection = nextSectionIdx === -1 ? body.slice(onboardingStart) : body.slice(onboardingStart, nextSectionIdx);
  assert.ok(onboardingSection.includes("import"), "## /sim — Project Onboarding should document import");
  assert.ok(onboardingSection.includes("dry_run"), "## /sim — Project Onboarding should document dry_run");
  assert.ok(onboardingSection.includes("check_tools"), "## /sim — Project Onboarding should document check_tools");
  assert.ok(onboardingSection.includes("meta"), "## /sim — Project Onboarding should document free-form meta");
  assert.ok(
    onboardingSection.includes("approval"),
    "## /sim — Project Onboarding should require explicit user approval before writing",
  );
  for (const forbidden of ["meta_fields", "/sim init", "/sim log", "/sim check"]) {
    assert.equal(body.includes(forbidden), false, `SKILL.md must not reference ${forbidden}`);
  }
  const workflowStart = body.indexOf("## Automatic Agent Workflow");
  assert.ok(workflowStart !== -1, "SKILL.md should document ## Automatic Agent Workflow");
  const workflowSection = body.slice(workflowStart);
  assert.ok(
    workflowSection.includes("available skills") && workflowSection.includes("tools_dir"),
    "## Automatic Agent Workflow should refer to available skills and tools_dir",
  );
  assert.ok(
    workflowSection.includes("prefix cache") && workflowSection.includes("wave boundary"),
    "## Automatic Agent Workflow should document deferred SKILL.md updates for prompt-cache preservation",
  );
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

function assertBooleanAdditionalProperties(node: unknown, schemaPath: string): void {
  if (!node || typeof node !== "object" || Array.isArray(node)) return;
  const record = node as Record<string, unknown>;
  if ("additionalProperties" in record) {
    assert.equal(
      typeof record.additionalProperties,
      "boolean",
      `${schemaPath}.additionalProperties must be a boolean`,
    );
  }
  if (record.type === "array") {
    assert.ok(
      record.items && typeof record.items === "object" && !Array.isArray(record.items),
      `${schemaPath}.items must be a schema object`,
    );
    assertBooleanAdditionalProperties(record.items, `${schemaPath}.items`);
  }
  if (record.properties && typeof record.properties === "object" && !Array.isArray(record.properties)) {
    for (const [key, child] of Object.entries(record.properties as Record<string, unknown>)) {
      assertBooleanAdditionalProperties(child, `${schemaPath}.properties.${key}`);
    }
  }
}

test("Cordis/DSH apply() registers SkillProvider and native sim tool without shadowing /sim", async (t) => {
  assert.equal(pluginName, "sim-harness");
  assert.deepEqual([...inject], ["skills", "tools"]);
  assert.equal(BUNDLED_SKILL_RANK, 600);
  assert.ok(fs.existsSync(path.join(skillsRoot(), "sim", "SKILL.md")));
  assert.equal(mcpServerPath(), MCP_DIST);

  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  copyToyProject(dir, false);

  const fallbackDir = makeTempDir();
  t.after(() => rmDir(fallbackDir));
  copyToyProject(fallbackDir, false);

  const fakeSession = { id: "session-1" };
  const registeredProviders: DshSkillProvider[] = [];
  const registeredTools: DshToolDefinition[] = [];
  const registeredCommands: unknown[] = [];

  apply({
    get: (key) =>
      key === "workingDirectory"
        ? {
            get: (session: unknown) => (session === fakeSession ? dir : fallbackDir),
            defaultDirectory: fallbackDir,
          }
        : undefined,
    skills: {
      registerProvider: (factory) => {
        registeredProviders.push(factory());
      },
    },
    tools: {
      register: (tool) => registeredTools.push(tool),
    },
    commands: {
      register: (cmd: unknown) => registeredCommands.push(cmd),
    },
  } as Parameters<typeof apply>[0]);

  assert.equal(registeredProviders.length, 1);
  assert.equal(registeredTools.length, 1);
  // Never register on ctx.commands so `/sim` always invokes the `/sim` skill.
  assert.equal(registeredCommands.length, 0);

  const provider = registeredProviders[0];
  assert.equal(provider.name, "sim-harness");
  const candidates = await provider.list();
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].name, "sim");
  assert.equal(candidates[0].rank, 600);
  assert.equal(candidates[0].source, "bundled");
  assert.equal(candidates[0].provider, "sim-harness");
  assert.deepEqual(candidates[0].invocation, { modelInvocable: true, userInvocable: true });
  assert.deepEqual(candidates[0].resourceBase, {
    kind: "directory",
    path: path.join(skillsRoot(), "sim"),
  });
  assert.ok(candidates[0].description.length > 0);

  const skillDef = await provider.get(candidates[0]);
  assert.ok(skillDef);
  assert.equal(skillDef.content.startsWith("---"), false, "loaded skill content should strip frontmatter");
  assert.ok(skillDef.content.includes("# /sim"), "loaded skill content should contain Markdown body");

  const simTool = registeredTools[0];
  assert.equal(simTool.name, "sim");
  assert.deepEqual(simTool.output.schema, { type: "string" });
  assert.deepEqual(simTool.output.render({}, "hello"), [{ type: "text", text: "hello" }]);
  assert.equal(simTool.parameters.type, "object");
  assert.deepEqual(simTool.parameters.required, ["action"]);
  assertBooleanAdditionalProperties(simTool.parameters, "parameters");

  assert.equal(simTool.isConcurrencySafe({ action: "summary" }), true);
  assert.equal(simTool.isConcurrencySafe({ action: "show" }), true);
  assert.equal(simTool.isConcurrencySafe({ action: "find" }), true);
  assert.equal(simTool.isConcurrencySafe({ action: "check_tools" }), true);
  assert.equal(simTool.isConcurrencySafe({ action: "log" }), false);
  assert.equal(simTool.isConcurrencySafe({ action: "init" }), false);

  // Exercise registered DSH `sim` tool inheriting cwd from workingDirectory.get(exec.agent.session)
  const initOut = await simTool.execute({ action: "init" }, { agent: { session: fakeSession } });
  assert.ok(initOut.includes("Initialized sim-harness"), initOut);

  const logOut = await simTool.execute(
    {
      action: "log",
      name: "DSH tool bug",
      what: "Tested via DSH ctx.tools",
      observed: "Still broken",
      verdict: "falsified",
    },
    { agent: { session: fakeSession } },
  );
  assert.ok(logOut.includes("Created P1: attempt 1 falsified (reverted)"));

  const summaryOut = await simTool.execute({ action: "summary" }, { agent: { session: fakeSession } });
  assert.ok(summaryOut.includes("DSH tool bug"));

  // Exercise fallback to workingDirectory.defaultDirectory when exec.agent is omitted
  const fallbackInitOut = await simTool.execute({ action: "init" }, {});
  assert.ok(fallbackInitOut.includes("Initialized sim-harness"), fallbackInitOut);
  assert.ok(fs.existsSync(path.join(fallbackDir, ".sim", "ledger.json")));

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
