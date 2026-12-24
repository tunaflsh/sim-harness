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
  readUsageEvents,
  skillsRoot,
  VERSION,
  type DshSkillProvider,
  type DshToolDefinition,
} from "../src/index.js";
import { validateSkill } from "../src/tool-gate/frontmatter.js";
import { CLI_DIST, copyToyProject, makeTempDir, MCP_DIST, REPO, rmDir } from "./helpers.js";

const ALLOWED_MANIFEST_KEYS = new Set(["name", "displayName", "description", "version", "suggestedPrompts", "logo"]);

test("root plugin.json and mcp_config.json satisfy strict manifest contract", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, "plugin.json"), "utf8")) as Record<string, unknown>;
  for (const key of Object.keys(manifest)) {
    assert.ok(ALLOWED_MANIFEST_KEYS.has(key), `unexpected plugin.json key: ${key}`);
  }
  assert.equal(manifest.name, "sim-harness");
  assert.equal(manifest.displayName, "SIM Harness");
  assert.equal(manifest.version, VERSION);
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
  assert.equal(pkg.version, VERSION);
  assert.equal(pkg.type, "module");
  assert.deepEqual(pkg.bin, { sim: "./dist/cli.js" });
  const deps = (pkg.dependencies as Record<string, string> | undefined) ?? {};
  assert.deepEqual(deps, {}, "runtime dependencies must be empty");

  const files = pkg.files as string[] | undefined;
  assert.ok(Array.isArray(files) && files.includes("bin"), 'package.json "files" must include bin');
  assert.ok(Array.isArray(files) && files.includes("mcp_config.json"), 'package.json "files" must include mcp_config.json');
  assert.ok(Array.isArray(files) && files.includes("agents"), 'package.json "files" must include agents');
  assert.ok(Array.isArray(files) && files.includes("rules"), 'package.json "files" must include rules');
  assert.ok(Array.isArray(files) && files.includes("CHANGELOG.md"), 'package.json "files" must include CHANGELOG.md');
  const changelogPath = path.join(REPO, "CHANGELOG.md");
  assert.ok(fs.existsSync(changelogPath), "CHANGELOG.md must exist at repo root");
  assert.ok(
    fs.readFileSync(changelogPath, "utf8").includes(`## [${VERSION}]`),
    `CHANGELOG.md must contain a ## [${VERSION}] section`,
  );
  const agentPath = path.join(REPO, "agents", "sim-selector.md");
  assert.ok(fs.existsSync(agentPath), "agents/sim-selector.md must exist");
  const agentText = fs.readFileSync(agentPath, "utf8");
  assert.match(agentText, /^name:\s*sim-selector$/m);
  assert.match(agentText, /^description:\s*.+$/m);
  assert.match(agentText, /^mainAgent:\s*false$/m);
  assert.match(agentText, /^subagent:\s*true$/m);
  assert.match(agentText, /^inheritMcp:\s*true$/m);
  assert.match(agentText, /^inheritCustomizations:\s*true$/m);
  assert.ok(
    agentText.includes("`summary`") &&
      agentText.includes("`status: true`") &&
      agentText.includes("`select`") &&
      agentText.includes("`dismiss_all: true`") &&
      agentText.includes("self-contained") &&
      agentText.includes("`problem_id`") &&
      agentText.includes("shared `P#`"),
  );
  assert.equal(agentText.includes("`fixed`, `partial`, `falsified`"), false);
  const rulePath = path.join(REPO, "rules", "subagents.md");
  assert.ok(fs.existsSync(rulePath), "rules/subagents.md must exist");
  const ruleText = fs.readFileSync(rulePath, "utf8");
  assert.match(ruleText, /trigger:\s*model_decision/);
  assert.ok(ruleText.includes("internal coordinators"));
  assert.ok(ruleText.includes("/swarm") && ruleText.includes("/sim-propose") && ruleText.includes('workspace: "inherit"'));
  assert.ok(ruleText.includes("`archive`") && ruleText.includes("`consolidate`"));
  assert.ok(ruleText.includes("<skills_dir>/"));
  assert.ok(ruleText.includes("`include_queue: true`"));
  assert.ok(ruleText.includes("`EnableMCPTools: true`"));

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
  const binShim = path.join(REPO, "bin", "sim");
  for (const binFile of [CLI_DIST, MCP_DIST, binShim]) {
    assert.ok(fs.existsSync(binFile), `${path.basename(binFile)} must be built`);
    const text = fs.readFileSync(binFile, "utf8");
    assert.ok(text.startsWith("#!/usr/bin/env node\n"), `${path.basename(binFile)} must have node shebang`);
    assert.ok((fs.statSync(binFile).mode & 0o111) !== 0, `${path.basename(binFile)} must be executable`);
  }
  const shimRes = spawnSync(binShim, ["--version"], { cwd: REPO, encoding: "utf8" });
  assert.equal(shimRes.status, 0, `bin/sim --version failed: ${shimRes.stderr}`);
  assert.equal(shimRes.stdout.trim(), `sim-harness ${VERSION}`);

  const distRoot = path.join(REPO, "dist");
  const distFiles: string[] = [];
  const walkJs = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkJs(full);
      } else if (entry.isFile() && entry.name.endsWith(".js")) {
        distFiles.push(path.relative(distRoot, full));
      }
    }
  };
  walkJs(distRoot);
  assert.ok(distFiles.length >= 40, `expected recursive dist/ scan to inspect >=40 .js files, got ${distFiles.length}`);

  const importPatterns = [
    /\b(?:import|export)\b[^"']*?\bfrom\s+["']([^"']+)["']/g,
    /^\s*import\s+["']([^"']+)["']/gm,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const relFile of distFiles) {
    const content = fs.readFileSync(path.join(distRoot, relFile), "utf8");
    for (const re of importPatterns) {
      for (const m of content.matchAll(re)) {
        const spec = m[1];
        assert.ok(
          spec.startsWith("node:") || spec.startsWith("./") || spec.startsWith("../"),
          `${relFile} imports non-builtin runtime module: ${spec}`,
        );
      }
    }
  }
});

test("skills/sim/SKILL.md validates and stays focused on /sim onboarding", () => {
  const skillPath = path.join(REPO, "skills", "sim", "SKILL.md");
  const res = validateSkill(skillPath, "sim");
  assert.equal(res.ok, true, res.problem);
  assert.ok(res.description.length <= 1024);
  assert.ok(res.description.includes("SIM") && res.description.includes("Onboard"));

  const body = fs.readFileSync(skillPath, "utf8");
  assert.ok(body.includes("# /sim"));
  assert.ok(body.includes("SIM tools") && body.includes("`sim` CLI"));
  assert.ok(
    body.includes("**Inspect:**") &&
      body.includes("**Orient and discuss before writing:**") &&
      body.includes("**Apply:**") &&
      body.includes("**Verify:**"),
  );
  assert.ok(body.includes("`record`") && body.includes("`timestamp`") && body.includes("`consolidate`") && body.includes("`archive`"));
  assert.ok(
    body.includes(".sim/skill-drafts/<name>.md") &&
      body.includes("`tool_rule`") &&
      body.includes("standalone skills") &&
      body.includes("multi-capability tool subproject") &&
      body.includes("slim hub") &&
      body.includes("focused standalone capability skills") &&
      body.includes("no 1:1 script requirement") &&
      body.includes("`check_tools`") &&
      body.includes("`promote: true`") &&
      body.includes("`include_queue: true`") &&
      body.includes("`install_git_hook: true`"),
  );

  for (const fakeSub of ["/sim init", "/sim log", "/sim check"]) {
    assert.equal(body.includes(fakeSub), false, `SKILL.md must not claim slash subcommand '${fakeSub}'`);
  }
});

test("skills/sim-propose/SKILL.md validates and stays harness-agnostic", () => {
  const skillPath = path.join(REPO, "skills", "sim-propose", "SKILL.md");
  const res = validateSkill(skillPath, "sim-propose");
  assert.equal(res.ok, true, res.problem);
  assert.ok(res.description.length <= 1024);

  const body = fs.readFileSync(skillPath, "utf8");
  assert.ok(body.includes("# /sim-propose"));
  assert.ok(body.includes("`propose`") && body.includes("`select`") && body.includes("`goal`"));
  assert.ok(body.includes("`/sim-select`") && body.includes("`record`"));
  assert.ok(body.includes("2–16") && body.includes("fractional factorial") && body.includes('workspace: "inherit"'));
  assert.ok(body.includes("problem-level `name`") && body.includes("node_modules"));

  for (const harnessLeak of ["define_subagent", "/teamwork", "/boost", "EnableMCPTools", "sim_propose", "Antigravity", "Claude"]) {
    assert.equal(body.includes(harnessLeak), false, `sim-propose SKILL.md must stay harness-agnostic (found '${harnessLeak}')`);
  }
});

test("skills/sim-select/SKILL.md validates and stays harness-agnostic", () => {
  const skillPath = path.join(REPO, "skills", "sim-select", "SKILL.md");
  const res = validateSkill(skillPath, "sim-select");
  assert.equal(res.ok, true, res.problem);
  assert.ok(res.description.length <= 1024);

  const body = fs.readFileSync(skillPath, "utf8");
  assert.ok(body.includes("# /sim-select"));
  assert.ok(body.includes("sim-selector") && body.includes("`status: true`") && body.includes("select"));
  assert.ok(body.includes("summary") && body.includes("dismiss_all: true") && body.includes("conversation history"));
  assert.ok(body.includes("shared `P#`"));

  for (const harnessLeak of ["define_subagent", "invoke_subagent", "/teamwork", "/boost", "EnableMCPTools", "sim_propose", "Antigravity", "Claude"]) {
    assert.equal(body.includes(harnessLeak), false, `sim-select SKILL.md must stay harness-agnostic (found '${harnessLeak}')`);
  }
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

test("Cordis/DSH apply() registers SkillProvider (3 skills) and 9 native sim_* tools without shadowing /sim", async (t) => {
  assert.equal(pluginName, "sim-harness");
  assert.deepEqual([...inject], ["skills", "tools"]);
  assert.equal(BUNDLED_SKILL_RANK, 600);
  assert.ok(fs.existsSync(path.join(skillsRoot(), "sim", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(skillsRoot(), "sim-propose", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(skillsRoot(), "sim-select", "SKILL.md")));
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
  assert.equal(registeredTools.length, 9);
  // Never register on ctx.commands so `/sim` always invokes the `/sim` skill.
  assert.equal(registeredCommands.length, 0);

  const provider = registeredProviders[0];
  assert.equal(provider.name, "sim-harness");
  const candidates = await provider.list();
  assert.equal(candidates.length, 3);
  assert.deepEqual(
    candidates.map((c) => c.name),
    ["sim", "sim-propose", "sim-select"],
  );
  for (const cand of candidates) {
    assert.equal(cand.rank, 600);
    assert.equal(cand.source, "bundled");
    assert.equal(cand.provider, "sim-harness");
    assert.deepEqual(cand.invocation, { modelInvocable: true, userInvocable: true });
    assert.deepEqual(cand.resourceBase, {
      kind: "directory",
      path: path.join(skillsRoot(), cand.name),
    });
    assert.ok(cand.description.length > 0);
    const skillDef = await provider.get(cand);
    assert.ok(skillDef);
    assert.equal(skillDef.content.startsWith("---"), false, `${cand.name}: loaded skill content should strip frontmatter`);
    assert.ok(skillDef.content.includes(`# /${cand.name}`), `${cand.name}: loaded skill content should contain Markdown body`);
  }

  const byName = new Map(registeredTools.map((tool) => [tool.name, tool]));
  assert.deepEqual(
    registeredTools.map((tool) => tool.name),
    [
      "sim_summary",
      "sim_find",
      "sim_check_tools",
      "sim_record",
      "sim_propose",
      "sim_select",
      "sim_archive",
      "sim_consolidate",
      "sim_init",
    ],
  );

  const readOnlyNames = new Set(["sim_summary", "sim_find", "sim_check_tools"]);
  for (const tool of registeredTools) {
    assert.deepEqual(tool.output.schema, { type: "string" });
    assert.deepEqual(tool.output.render({}, "hello"), [{ type: "text", text: "hello" }]);
    assert.equal(tool.parameters.type, "object");
    assert.equal((tool.parameters.required ?? []).includes("cwd"), false, `${tool.name} must keep cwd optional in DSH`);
    assertBooleanAdditionalProperties(tool.parameters, `${tool.name}.parameters`);
    assert.equal(tool.isConcurrencySafe({}), readOnlyNames.has(tool.name), `${tool.name} concurrency safety mismatch`);
  }
  const dshCheckTools = byName.get("sim_check_tools")!;
  assert.equal(dshCheckTools.isConcurrencySafe({}), true);
  assert.equal(dshCheckTools.isConcurrencySafe({ strict: true }), true);
  assert.equal(dshCheckTools.isConcurrencySafe({ promote: true }), false);
  assert.equal(dshCheckTools.isConcurrencySafe({ dismiss: true, skill: "foo" }), false);

  // Exercise registered DSH `sim_*` tools inheriting cwd from workingDirectory.get(exec.agent.session)
  const initOut = await byName.get("sim_init")!.execute({}, { agent: { session: fakeSession } });
  assert.ok(initOut.includes("Initialized sim-harness"), initOut);

  const queueOut = await byName.get("sim_record")!.execute(
    {
      name: "DSH tool bug",
      what: "Tested via DSH ctx.tools",
      observed: "Still broken",
      verdict: "falsified",
    },
    { agent: { session: fakeSession } },
  );
  assert.ok(queueOut.includes("Queued Q1"));

  const promoOut = await byName.get("sim_record")!.execute(
    { id: "Q1", promote: true },
    { agent: { session: fakeSession } },
  );
  assert.ok(promoOut.includes("Promoted Q1 -> Created P1: attempt 1 falsified (reverted)"));

  const oneStepOut = await byName.get("sim_record")!.execute(
    {
      id: "P1",
      what: "Fixed directly via 1-step record",
      observed: "Tests pass",
      verdict: "fixed",
      promote: true,
    },
    { agent: { session: fakeSession } },
  );
  assert.ok(oneStepOut.includes("Recorded -> Updated P1: attempt 2 fixed"));

  const summaryOut = await byName.get("sim_summary")!.execute({}, { agent: { session: fakeSession } });
  assert.ok(summaryOut.includes("DSH tool bug"));

  // Exercise fallback to workingDirectory.defaultDirectory when exec.agent is omitted
  const fallbackInitOut = await byName.get("sim_init")!.execute({}, {});
  assert.ok(fallbackInitOut.includes("Initialized sim-harness"), fallbackInitOut);
  assert.ok(fs.existsSync(path.join(fallbackDir, ".sim", "ledger.json")));

  // Exercise DSH sim_summary multi-workspace extra_cwds schema, concurrency safety, and dual-repo telemetry
  const dshSummary = byName.get("sim_summary")!;
  assert.ok("extra_cwds" in ((dshSummary.parameters.properties as Record<string, unknown>) ?? {}));
  assert.equal(dshSummary.isConcurrencySafe({ extra_cwds: [fallbackDir] }), true);
  const dshMultiOut = await dshSummary.execute({ extra_cwds: [fallbackDir] }, { agent: { session: fakeSession } });
  assert.equal(dshMultiOut.split("How to use these entries:").length - 1, 1);
  assert.ok(dshMultiOut.includes("DSH tool bug"));
  assert.ok(dshMultiOut.includes(`## Workspace: ${path.basename(fallbackDir)}`));
  const fallbackSummaryEvents = readUsageEvents(fallbackDir).events.filter((e) => e.tool === "summary");
  assert.equal(fallbackSummaryEvents.length, 1);
  assert.equal(fallbackSummaryEvents[0].channel, "dsh");

  // Exercise DSH sim_select schema exposure for shared-P# overrides
  const dshSelect = byName.get("sim_select")!;
  const dshSelectProps = (dshSelect.parameters.properties as Record<string, unknown>) ?? {};
  assert.ok("problem_id" in dshSelectProps);
  assert.ok("name" in dshSelectProps);
  assert.equal(dshSelect.isConcurrencySafe({}), false);

  apply(undefined); // safe no-op
});

test("agy plugin validate . passes with zero errors (agents 1, skills 3, rules 1, mcpServers 1)", (t) => {
  const probe = spawnSync("agy", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) {
    t.skip("agy CLI not installed");
    return;
  }
  const res = spawnSync("agy", ["plugin", "validate", "--json", "."], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(res.status, 0, `agy plugin validate failed:\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  const parsed = JSON.parse(res.stdout) as {
    components?: { agents?: number; skills?: number; rules?: number; mcpServers?: number };
  };
  assert.equal(parsed.components?.agents, 1);
  assert.equal(parsed.components?.skills, 3);
  assert.equal(parsed.components?.rules, 1);
  assert.equal(parsed.components?.mcpServers, 1);
});
