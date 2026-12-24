import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { executeSimTool } from "../src/mcp.js";
import { copyToyProject, makeSkill, makeTempDir, makeTool, rmDir } from "./helpers.js";
import { recordDirect } from "./mcp-helpers.js";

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
    tools_dir: "scripts",
    skills_dir: "docs/skills",
    tool_gate_mode: "warn",
    tools_ignore: ["common_*", "*.tmp"],
    summary_budget_chars: 8192,
    vcs_mode: "local",
    sync_targets: ["AGENTS.md", "CLAUDE.md"],
    queue_rule: "Queue failed builds and regressions via `queue`.",
    tool_rule: "Prefer in-process `/rtx` commands and draft skills in `.sim/skill-drafts/<name>.md`.",
  });
  assert.equal(Boolean(initAll.isError), false, initAll.text);
  const cfg1 = JSON.parse(fs.readFileSync(path.join(project, ".sim", "config.json"), "utf8"));
  assert.equal("project" in cfg1, false);
  assert.equal(cfg1.tools_dir, "scripts");
  assert.equal(cfg1.skills_dir, "docs/skills");
  assert.equal(cfg1.tool_gate_mode, "warn");
  assert.deepEqual(cfg1.tools_ignore, ["common_*", "*.tmp"]);
  assert.equal(cfg1.summary_budget_chars, 8192);
  assert.equal(cfg1.vcs_mode, "local");
  assert.deepEqual(cfg1.sync_targets, ["AGENTS.md", "CLAUDE.md"]);
  assert.equal(cfg1.queue_rule, "Queue failed builds and regressions via `queue`.");
  assert.equal(
    cfg1.tool_rule,
    "Prefer in-process `/rtx` commands and draft skills in `.sim/skill-drafts/<name>.md`.",
  );
  const agentsText1 = fs.readFileSync(path.join(project, "AGENTS.md"), "utf8");
  assert.ok(agentsText1.includes("`docs/skills/`"));
  assert.equal(agentsText1.includes("Queue failed builds and regressions"), false);
  const sum1 = await executeSimTool("summary", { cwd: project });
  assert.equal(Boolean(sum1.isError), false, sum1.text);
  assert.ok(sum1.text.includes("- Recording policy: Queue failed builds and regressions via `queue`."));
  assert.ok(
    sum1.text.includes(
      "- Tooling policy: Prefer in-process `/rtx` commands and draft skills in `.sim/skill-drafts/<name>.md`.",
    ),
  );

  // Record an entry, then re-init preserves existing ledger and merges updated options; tool_rule="" resets and omits key
  await recordDirect({
    cwd: project,
    name: "Survives reinit",
    what: "Tested merge",
    observed: "Kept ledger",
    verdict: "fixed",
  });
  const keepToolRule = await executeSimTool("init", {
    cwd: project,
    tools_dir: "tools",
    queue_rule: "",
  });
  assert.equal(Boolean(keepToolRule.isError), false, keepToolRule.text);
  assert.ok(keepToolRule.text.includes("kept existing"));
  const cfgKeep = JSON.parse(fs.readFileSync(path.join(project, ".sim", "config.json"), "utf8"));
  assert.equal(
    cfgKeep.tool_rule,
    "Prefer in-process `/rtx` commands and draft skills in `.sim/skill-drafts/<name>.md`.",
  );

  const merged = await executeSimTool("init", {
    cwd: project,
    tool_rule: "",
  });
  assert.equal(Boolean(merged.isError), false, merged.text);
  const cfg2 = JSON.parse(fs.readFileSync(path.join(project, ".sim", "config.json"), "utf8"));
  assert.equal(cfg2.tools_dir, "tools");
  assert.equal(cfg2.summary_budget_chars, 8192);
  assert.equal(cfg2.vcs_mode, "local");
  assert.equal(cfg2.queue_rule, "");
  assert.equal("tool_rule" in cfg2, false);
  const sumReset = await executeSimTool("summary", { cwd: project });
  assert.equal(Boolean(sumReset.isError), false, sumReset.text);
  assert.ok(sumReset.text.includes("in-process commands, live client APIs, helper mods, or scripts"));
  assert.ok(merged.text.includes("sync:   AGENTS.md (unchanged)"));

  // Removed params like project_name, force, and propose_dir are rejected cleanly on MCP init
  const badProjectName = await executeSimTool("init", { cwd: project, project_name: "legacy" });
  assert.equal(badProjectName.isError, true);
  assert.match(badProjectName.text, /unknown argument\(s\) for tool 'init': project_name/);
  const badForce = await executeSimTool("init", { cwd: project, force: true });
  assert.equal(badForce.isError, true);
  assert.match(badForce.text, /unknown argument\(s\) for tool 'init': force/);
  const badProposeDir = await executeSimTool("init", { cwd: project, propose_dir: ".sim/worktrees" });
  assert.equal(badProposeDir.isError, true);
  assert.match(badProposeDir.text, /unknown argument\(s\) for tool 'init': propose_dir/);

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

  // record stage + promote (create + update)
  const q1 = await executeSimTool("record", {
    cwd: project,
    name: "MCP cache bug",
    what: "Tried bypass",
    observed: "Still broken",
    verdict: "falsified",
  });
  assert.equal(Boolean(q1.isError), false, q1.text);
  assertAgentsUntouched("record stage (create)");
  const p1 = await executeSimTool("record", { cwd: project, id: "Q1", promote: true });
  assert.equal(Boolean(p1.isError), false, p1.text);
  assertAgentsUntouched("record promote (create)");

  const p2 = await executeSimTool("record", {
    cwd: project,
    id: "P1",
    what: "Tried key prefix",
    observed: "Partially fixed",
    verdict: "partial",
    promote: true,
  });
  assert.equal(Boolean(p2.isError), false, p2.text);
  assertAgentsUntouched("record 1-step (update)");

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

  // check_tools + promote (skills)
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
  const promoted = await executeSimTool("check_tools", { cwd: project, promote: true });
  assert.equal(Boolean(promoted.isError), false, promoted.text);
  assertAgentsUntouched("check_tools (promote)");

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

test("MCP check_tools and promote govern standalone skill drafts with tools_dir enabled and disabled", async (t) => {
  const project = makeTempDir("sim-mcp-standalone-skills-");
  t.after(() => rmDir(project));
  copyToyProject(project, false);

  const initDisabled = await executeSimTool("init", { cwd: project, tools_dir: "" });
  assert.equal(Boolean(initDisabled.isError), false, initDisabled.text);

  const draftsDir = path.join(project, ".sim", "skill-drafts");
  fs.mkdirSync(draftsDir, { recursive: true });
  fs.writeFileSync(
    path.join(draftsDir, "rtx-console.md"),
    "---\nname: rtx-console\ndescription: Invoke live in-process /rtx console commands.\n---\n\n# rtx-console\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(draftsDir, "http-bridge.md"),
    "---\nname: http-bridge\ndescription: Send commands over the client localhost HTTP bridge.\n---\n\n# http-bridge\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(draftsDir, "broken-skill.md"),
    "---\nname: wrong-stem\ndescription: Invalid name.\n---\n",
    "utf8",
  );

  // check_tools surfaces all standalone drafts even when tools_dir is disabled
  const checkRes = await executeSimTool("check_tools", { cwd: project });
  assert.equal(Boolean(checkRes.isError), false, checkRes.text);
  assert.ok(checkRes.text.includes("[draft] .sim/skill-drafts/rtx-console.md -> .agents/skills/rtx-console/SKILL.md: ready"));
  assert.ok(checkRes.text.includes("[draft] .sim/skill-drafts/broken-skill.md: invalid draft:"));

  // Targeted promote succeeds for valid standalone skill, rejects invalid standalone skill
  const promoOne = await executeSimTool("check_tools", { cwd: project, promote: true, skill: "rtx-console" });
  assert.equal(Boolean(promoOne.isError), false, promoOne.text);
  assert.ok(promoOne.text.includes("Promoted .sim/skill-drafts/rtx-console.md -> .agents/skills/rtx-console/SKILL.md"));
  assert.equal(fs.existsSync(path.join(project, ".agents", "skills", "rtx-console", "SKILL.md")), true);

  const promoBad = await executeSimTool("check_tools", { cwd: project, promote: true, skill: "broken-skill" });
  assert.equal(promoBad.isError, true);
  assert.equal(fs.existsSync(path.join(project, ".agents", "skills", "broken-skill", "SKILL.md")), false);

  // Dismiss invalid draft then bulk promote remaining standalone draft
  const dismissBad = await executeSimTool("check_tools", { cwd: project, skill: "broken-skill", dismiss: true });
  assert.equal(Boolean(dismissBad.isError), false, dismissBad.text);
  const promoBulk = await executeSimTool("check_tools", { cwd: project, promote: true });
  assert.equal(Boolean(promoBulk.isError), false, promoBulk.text);
  assert.ok(promoBulk.text.includes("Promoted .sim/skill-drafts/http-bridge.md -> .agents/skills/http-bridge/SKILL.md"));
  assert.equal(fs.existsSync(draftsDir), false);
});
