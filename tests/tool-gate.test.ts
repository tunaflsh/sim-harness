import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { defaultConfig, loadConfig, validateConfig, writeConfig } from "../src/config.js";
import { SimError } from "../src/core/errors.js";
import { discoverTools, PROJECT_MANIFESTS, validateSkill } from "../src/index.js";
import { checkTools, formatToolReport, SKILL_DRAFTS_DIR } from "../src/tool-gate/drafts.js";
import { ToolReport, type ToolReportDict, type ToolStatus } from "../src/tool-gate/types.js";
import { assertOk, copyToyProject, gitAvailable, initGitRepo, makeSkill, makeTempDir, makeTool, rmDir, runCliSync } from "./helpers.js";

function setupProj(dir: string): void {
  writeConfig(dir, defaultConfig());
}

function checkWith(dir: string, overrides: Record<string, unknown> = {}): ToolReport {
  const cfg = validateConfig({ ...loadConfig(dir), ...overrides });
  return checkTools(dir, cfg);
}

test("no tools dir is ok", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  setupProj(dir);
  const report = checkWith(dir);
  assert.equal(report.ok, true);
  assert.deepEqual(report.tools, []);
  assert.equal(report.enabled, true);
});

test("missing SKILL.md detected then fixed", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  setupProj(dir);

  makeTool(dir, "capture-frame.sh");
  let report = checkWith(dir);
  assert.equal(report.ok, false);
  assert.equal(report.tools.length, 1);
  const [tool] = report.tools;
  assert.equal(tool.name, "capture-frame");
  assert.equal(tool.path, "tools/capture-frame.sh");
  assert.equal(tool.skill_path, ".agents/skills/capture-frame/SKILL.md");
  assert.equal(tool.problem, "missing SKILL.md");
  assert.ok(report.failureMessage().includes("Undocumented tool(s) in tools/: capture-frame."));

  makeSkill(dir, "capture-frame", "Capture frame & diff against reference");
  report = checkWith(dir);
  assert.equal(report.ok, true);
  assert.equal(report.tools[0].description, "Capture frame & diff against reference");
});

test("invalid and valid YAML frontmatter variants", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  setupProj(dir);
  makeTool(dir, "t.py", "print(1)\n");

  const invalidCases: Array<[string, string]> = [
    ["# no frontmatter\n", "invalid SKILL.md: missing --- frontmatter"],
    ["---\nname: t\n", "invalid SKILL.md: missing --- frontmatter"],
    ["---\nname: t\n---\n", "invalid SKILL.md: missing description"],
    ["---\ndescription: does t\n---\n", "invalid SKILL.md: missing name"],
    ["---\nname: ''\ndescription:\n---\n", "invalid SKILL.md: missing name + description"],
    ["---\nname: other\ndescription: d\n---\n", "invalid SKILL.md: name 'other' != 't'"],
  ];

  for (const [fm, expectedProblem] of invalidCases) {
    makeSkill(dir, "t", "", { frontmatter: fm });
    const [tool] = checkWith(dir).tools;
    assert.equal(tool.ok, false);
    assert.equal(tool.problem, expectedProblem);
  }

  const validCases: Array<[string, string]> = [
    ['---\nname: "t"\ndescription: "Quoted: with colon"\n---\n', "Quoted: with colon"],
    ['---\nname: "t" # trailing comment\ndescription: "Fix #42" # comment\n---\n', "Fix #42"],
    ["---\nname: 't' # comment\ndescription: 'it''s #1' # trailing\n---\n", "it's #1"],
    ['---\nname: t\ndescription: "path\\\\to\\\\file and \\"quote\\""\n---\n', 'path\\to\\file and "quote"'],
    ["---\nname: 't'\ndescription: 'it''s fine'\n---\n", "it's fine"],
    ["---\nname: t\ndescription: >\n  Folded line one\n  line two\n---\n", "Folded line one line two"],
    ["---\nname: t\ndescription: |\n  Literal\n  block\n---\n", "Literal\nblock"],
    ["---\nname: t\ndescription: Multi-line plain\n  continuation line\n---\n", "Multi-line plain continuation line"],
    ["\ufeff---\nname: t # comment\ndescription: plain\nmetadata:\n  k: v\n---\n", "plain"],
  ];

  for (const [fm, expectedDesc] of validCases) {
    makeSkill(dir, "t", "", { frontmatter: fm });
    const [tool] = checkWith(dir).tools;
    assert.equal(tool.ok, true, tool.problem);
    assert.equal(tool.description, expectedDesc);
  }
});

test("ignores non-tool files and detects by exec bit, extension, shebang, and package dir", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  setupProj(dir);

  makeTool(dir, "README.md", "# docs\n", { executable: true });
  makeTool(dir, "readme", "docs\n", { executable: true });
  makeTool(dir, "notes.md", "x\n", { executable: false });
  makeTool(dir, ".hidden.sh", "#!/bin/sh\n", { executable: true });
  makeTool(dir, "__init__.py", "", { executable: false });
  makeTool(dir, "data.csv", "a,b\n", { executable: false });
  makeTool(dir, "helper.pyc", "x", { executable: false });
  makeTool(dir, "backup.sh~", "x", { executable: true });
  fs.mkdirSync(path.join(dir, "tools", "__pycache__"), { recursive: true });
  fs.mkdirSync(path.join(dir, "tools", "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tools", "assets", "img.png"), "x");
  fs.symlinkSync(path.join(dir, "nowhere"), path.join(dir, "tools", "ghost.sh"));

  assert.deepEqual(checkWith(dir).tools, []);

  makeTool(dir, "by-exec", "binary-ish\n", { executable: true });
  makeTool(dir, "by-ext.py", "print(1)\n", { executable: false });
  makeTool(dir, "by-shebang", "#!/usr/bin/env python3\n", { executable: false });
  const pkg = path.join(dir, "tools", "pkgtool");
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "__main__.py"), "print(1)\n");
  const bundle = path.join(dir, "tools", "bundle");
  fs.mkdirSync(bundle, { recursive: true });
  fs.writeFileSync(path.join(bundle, "run"), "#!/bin/sh\n");
  fs.chmodSync(path.join(bundle, "run"), 0o755);

  assert.deepEqual(
    checkWith(dir).tools.map((x) => x.name),
    ["bundle", "by-exec", "by-ext", "by-shebang", "pkgtool"],
  );
});

test("tools_ignore globs, disabled gate, custom dirs, and formatToolReport", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  setupProj(dir);

  makeTool(dir, "common_lib.py", "x = 1\n", { executable: false });
  makeTool(dir, "real.sh");
  assert.deepEqual(
    checkWith(dir, { tools_ignore: ["common_*"] }).tools.map((x) => x.name),
    ["real"],
  );

  const disabled = checkWith(dir, { tools_dir: "" });
  assert.equal(disabled.ok, true);
  assert.equal(disabled.enabled, false);
  assert.ok(formatToolReport(disabled).includes("disabled"));

  makeTool(dir, "x.sh", "#!/bin/sh\n", { toolsDir: "scripts" });
  makeSkill(dir, "x", "Custom tool", { skillsDir: "docs/skills" });
  const custom = checkWith(dir, { tools_dir: "scripts", skills_dir: "docs/skills" });
  assert.equal(custom.ok, true);
  assert.equal(custom.tools[0].skill_path, "docs/skills/x/SKILL.md");

  makeSkill(dir, "real", "Real tool");
  const cfg = loadConfig(dir);
  const report = checkTools(dir, cfg);
  assert.equal(report.ok, false);
  const formatted = formatToolReport(report);
  assert.equal(formatted.includes("tools/real.sh"), false);
  assert.ok(formatted.includes("[FAIL] tools/common_lib.py: missing .agents/skills/common_lib/SKILL.md"));
  assert.ok(formatted.includes("Add missing .agents/skills/<stem>/SKILL.md"));
});

test("check-tools --staged ignores unstaged WIP tools and checks only staged tools", (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  copyToyProject(dir, true);
  assertOk(runCliSync(dir, ["init"]));

  // Baseline commit
  spawnSync("git", ["add", "."], { cwd: dir, encoding: "utf8" });
  spawnSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir, encoding: "utf8" });

  // Leave an undocumented WIP script unstaged in tools/ while staging an unrelated src/ change
  makeTool(dir, "wip-scratch.py", "print('wip')\n");
  fs.appendFileSync(path.join(dir, "src", "app.py"), "\n# unrelated edit\n", "utf8");
  spawnSync("git", ["add", "src/app.py"], { cwd: dir, encoding: "utf8" });

  // Unstaged check fails on wip-scratch.py, but --staged passes!
  assert.equal(runCliSync(dir, ["check-tools"]).status, 1);
  const stagedClean = assertOk(runCliSync(dir, ["check-tools", "--staged", "--strict"]));
  assert.match(stagedClean.stdout, /OK: no staged tools in tools\//);

  // Now stage a NEW undocumented tool -> --staged MUST fail (while still ignoring unstaged wip-scratch.py)
  makeTool(dir, "new-tool.sh");
  spawnSync("git", ["add", "tools/new-tool.sh"], { cwd: dir, encoding: "utf8" });
  const stagedFail = runCliSync(dir, ["check-tools", "--staged", "--strict", "--json"]);
  assert.equal(stagedFail.status, 1);
  const report = JSON.parse(stagedFail.stdout) as ToolReportDict;
  assert.equal(report.ok, false);
  assert.equal(report.staged, true);
  assert.deepEqual(
    report.tools.map((x) => x.name),
    ["new-tool"],
  );

  // Ready draft for a staged tool surfaces in --staged output while unrelated standalone drafts stay hidden
  const draftsDir = path.join(dir, SKILL_DRAFTS_DIR);
  fs.mkdirSync(draftsDir, { recursive: true });
  fs.writeFileSync(
    path.join(draftsDir, "new-tool.md"),
    "---\nname: new-tool\ndescription: Documented staged tool\n---\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(draftsDir, "unrelated-standalone.md"),
    "---\nname: unrelated-standalone\ndescription: Standalone workflow skill\n---\n",
    "utf8",
  );
  const stagedWithDraft = runCliSync(dir, ["check-tools", "--staged", "--strict"]);
  assert.equal(stagedWithDraft.status, 1);
  assert.ok(stagedWithDraft.stdout.includes("draft ready: .sim/skill-drafts/new-tool.md"));
  assert.equal(stagedWithDraft.stdout.includes("unrelated-standalone"), false);
  const stagedWithDraftJson = JSON.parse(
    runCliSync(dir, ["check-tools", "--staged", "--strict", "--json"]).stdout,
  ) as ToolReportDict;
  assert.deepEqual(stagedWithDraftJson.tools[0].draft, {
    path: ".sim/skill-drafts/new-tool.md",
    ok: true,
    problem: "",
  });
  assert.deepEqual(stagedWithDraftJson.standalone_drafts, []);
  fs.rmSync(draftsDir, { recursive: true, force: true });

  // Add SKILL.md for new-tool -> --staged passes even though wip-scratch.py is still undocumented!
  makeSkill(dir, "new-tool", "Documented staged tool");
  const stagedPass = assertOk(runCliSync(dir, ["check-tools", "--staged", "--strict"]));
  assert.match(stagedPass.stdout, /OK: 1 staged tool documented in tools\//);

  // Packaged tool dir staged via inner file
  const pkg = path.join(dir, "tools", "pkgtool");
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "__main__.py"), "print(1)\n");
  spawnSync("git", ["add", "tools/pkgtool/__main__.py"], { cwd: dir, encoding: "utf8" });
  const pkgFail = runCliSync(dir, ["check-tools", "--staged", "--strict", "--json"]);
  assert.equal(pkgFail.status, 1);
  assert.ok(JSON.parse(pkgFail.stdout).tools.some((x: ToolStatus) => x.name === "pkgtool" && !x.ok));

  // Staging deletion of an already-committed tool does NOT fail --staged
  makeSkill(dir, "pkgtool", "Pkg tool");
  spawnSync("git", ["add", "tools/", ".agents/"], { cwd: dir, encoding: "utf8" });
  spawnSync("git", ["rm", "--cached", "-f", "tools/wip-scratch.py"], { cwd: dir, encoding: "utf8" });
  spawnSync("git", ["commit", "-q", "-m", "add tools"], { cwd: dir, encoding: "utf8" });
  spawnSync("git", ["rm", "-q", "tools/new-tool.sh"], { cwd: dir, encoding: "utf8" });
  assertOk(runCliSync(dir, ["check-tools", "--staged", "--strict"]));
});

test("check-tools --staged outside git repository fails cleanly", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  setupProj(dir);
  assert.throws(
    () => checkTools(dir, loadConfig(dir), { staged: true }),
    (err: unknown) => err instanceof SimError && err.message.includes("staged tool check requires a git repository"),
  );
});

test("check-tools --staged works on an unborn git repo with zero commits", (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  initGitRepo(dir);
  setupProj(dir);
  makeTool(dir, "first.py", "print(1)\n");
  spawnSync("git", ["add", "tools/first.py"], { cwd: dir, encoding: "utf8" });
  const report = checkTools(dir, loadConfig(dir), { staged: true });
  assert.equal(report.ok, false);
  assert.deepEqual(
    report.tools.map((x) => x.name),
    ["first"],
  );
});

test("check-tools reports drafts in .sim/skill-drafts/ and promote --skills / --skill / --dismiss manages drafts", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  setupProj(dir);

  makeTool(dir, "capture.py", "print('cap')\n");
  makeTool(dir, "broken.py", "print('bad')\n");
  const draftsDir = path.join(dir, SKILL_DRAFTS_DIR);
  fs.mkdirSync(draftsDir, { recursive: true });
  const captureDraft = "---\nname: capture\ndescription: Capture frame buffer to PNG\n---\n\n# capture\nRun `tools/capture.py`.\n";
  const standaloneDraft = "---\nname: live-console\ndescription: Run in-process console debug commands.\n---\n\n# live-console\n";
  fs.writeFileSync(path.join(draftsDir, "capture.md"), captureDraft, "utf8");
  fs.writeFileSync(path.join(draftsDir, "broken.md"), "---\nname: wrong-name\ndescription: Oops\n---\n", "utf8");
  fs.writeFileSync(path.join(draftsDir, "live-console.md"), standaloneDraft, "utf8");
  fs.writeFileSync(path.join(draftsDir, "bad-standalone.md"), "---\nname: mismatch\ndescription: Bad standalone\n---\n", "utf8");

  // Read-only check surfaces valid/invalid tool drafts and valid/invalid standalone drafts without mutating disk
  const readOnly = checkTools(dir, loadConfig(dir));
  assert.equal(readOnly.ok, false);
  assert.deepEqual(readOnly.promoted, []);
  assert.deepEqual(readOnly.standalone_drafts, [
    {
      name: "bad-standalone",
      path: ".sim/skill-drafts/bad-standalone.md",
      skill_path: ".agents/skills/bad-standalone/SKILL.md",
      ok: false,
      problem: "invalid draft: name 'mismatch' != 'bad-standalone'",
    },
    {
      name: "live-console",
      path: ".sim/skill-drafts/live-console.md",
      skill_path: ".agents/skills/live-console/SKILL.md",
      ok: true,
      problem: "",
    },
  ]);
  const capStatus = readOnly.tools.find((x) => x.name === "capture");
  assert.equal(capStatus?.ok, false);
  assert.deepEqual(capStatus?.draft, { path: ".sim/skill-drafts/capture.md", ok: true, problem: "" });
  const badStatus = readOnly.tools.find((x) => x.name === "broken");
  assert.equal(badStatus?.draft?.ok, false);
  assert.match(badStatus?.draft?.problem ?? "", /invalid draft: name 'wrong-name' != 'broken'/);
  const formatted = formatToolReport(readOnly);
  assert.ok(formatted.includes("draft ready: .sim/skill-drafts/capture.md"));
  assert.ok(formatted.includes("draft invalid: .sim/skill-drafts/broken.md"));
  assert.ok(formatted.includes("[draft] .sim/skill-drafts/live-console.md -> .agents/skills/live-console/SKILL.md: ready"));
  assert.ok(formatted.includes("[draft] .sim/skill-drafts/bad-standalone.md: invalid draft:"));
  assert.ok(formatted.includes("sim check-tools --promote"));
  assert.equal(fs.existsSync(path.join(dir, ".agents", "skills", "capture", "SKILL.md")), false);
  assert.equal(fs.existsSync(path.join(dir, ".agents", "skills", "live-console", "SKILL.md")), false);

  // Promoting via `sim check-tools --promote` publishes valid tool + standalone drafts and leaves invalid drafts untouched
  const promo1 = runCliSync(dir, ["check-tools", "--promote", "--json"]);
  assert.equal(promo1.status, 1); // broken.py undocumented and bad-standalone invalid
  const d1 = JSON.parse(promo1.stdout) as ToolReportDict;
  assert.deepEqual(d1.promoted, [
    { name: "capture", from: ".sim/skill-drafts/capture.md", to: ".agents/skills/capture/SKILL.md" },
    { name: "live-console", from: ".sim/skill-drafts/live-console.md", to: ".agents/skills/live-console/SKILL.md" },
  ]);
  assert.equal(fs.readFileSync(path.join(dir, ".agents", "skills", "capture", "SKILL.md"), "utf8"), captureDraft);
  assert.equal(fs.readFileSync(path.join(dir, ".agents", "skills", "live-console", "SKILL.md"), "utf8"), standaloneDraft);
  assert.equal(fs.existsSync(path.join(draftsDir, "capture.md")), false);
  assert.equal(fs.existsSync(path.join(draftsDir, "live-console.md")), false);
  assert.equal(fs.existsSync(path.join(draftsDir, "broken.md")), true);
  assert.equal(fs.existsSync(path.join(draftsDir, "bad-standalone.md")), true);

  // Targeted promote rejects invalid standalone draft without publishing; --dismiss removes it cleanly
  const badSingle = runCliSync(dir, ["check-tools", "--promote", "--skill", "bad-standalone"]);
  assert.equal(badSingle.status, 2);
  assert.match(badSingle.stderr, /invalid draft/);
  assert.equal(fs.existsSync(path.join(dir, ".agents", "skills", "bad-standalone", "SKILL.md")), false);
  const dismissed = assertOk(runCliSync(dir, ["check-tools", "--dismiss", "--skill", "bad-standalone"]));
  assert.ok(dismissed.stdout.includes("Dismissed .sim/skill-drafts/bad-standalone.md"));
  assert.equal(fs.existsSync(path.join(draftsDir, "bad-standalone.md")), false);

  // Fixing broken.md + drafting an update for capture.md -> check-tools --promote --skill broken, then --promote cleans up .sim/skill-drafts/
  const updatedCapture = "---\nname: capture\ndescription: Capture and diff frame buffer\n---\n\n# capture v2\n";
  fs.writeFileSync(path.join(draftsDir, "capture.md"), updatedCapture, "utf8");
  fs.writeFileSync(path.join(draftsDir, "broken.md"), "---\nname: broken\ndescription: Fixed draft\n---\n", "utf8");

  const promoSingle = assertOk(runCliSync(dir, ["check-tools", "--promote", "--skill", "broken"]));
  assert.ok(promoSingle.stdout.includes("Promoted .sim/skill-drafts/broken.md -> .agents/skills/broken/SKILL.md"));
  assert.equal(fs.existsSync(path.join(draftsDir, "capture.md")), true);

  const promo2 = assertOk(runCliSync(dir, ["check-tools", "--promote"]));
  assert.ok(promo2.stdout.includes("Promoted .sim/skill-drafts/capture.md -> .agents/skills/capture/SKILL.md"));
  assert.ok(promo2.stdout.includes("OK: 2 tools documented in tools/."));
  assert.equal(fs.readFileSync(path.join(dir, ".agents", "skills", "capture", "SKILL.md"), "utf8"), updatedCapture);
  assert.equal(fs.existsSync(draftsDir), false); // empty drafts dir removed cleanly

  // Low-level library guard and CLI both reject staged + promote combination
  assert.throws(() => checkTools(dir, loadConfig(dir), { staged: true, promote: true }), SimError);
  assert.equal(runCliSync(dir, ["check-tools", "--staged", "--promote"]).status, 2);
});

test("standalone skill drafts work end-to-end when tools_dir is disabled and fail cleanly when invalid", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  writeConfig(dir, { ...defaultConfig(), tools_dir: "" });

  const draftsDir = path.join(dir, SKILL_DRAFTS_DIR);
  fs.mkdirSync(draftsDir, { recursive: true });
  const liveDebugDraft = "---\nname: live-debug\ndescription: Inspect live engine state via local IPC.\n---\n\n# live-debug\n";
  const hotReloadDraft = "---\nname: hot-reload\ndescription: Trigger hot shader reload in a running client.\n---\n\n# hot-reload\n";
  const badDraft = "---\nname: wrong\ndescription: Mismatched stem.\n---\n";
  fs.writeFileSync(path.join(draftsDir, "live-debug.md"), liveDebugDraft, "utf8");
  fs.writeFileSync(path.join(draftsDir, "hot-reload.md"), hotReloadDraft, "utf8");
  fs.writeFileSync(path.join(draftsDir, "bad-draft.md"), badDraft, "utf8");

  // Read-only check surfaces all standalone drafts even when tools_dir is ""
  const checkRes = assertOk(runCliSync(dir, ["check-tools", "--json"]));
  const checkJson = JSON.parse(checkRes.stdout) as ToolReportDict;
  assert.equal(checkJson.enabled, false);
  assert.equal(checkJson.ok, true);
  assert.deepEqual(
    checkJson.standalone_drafts.map((d) => [d.name, d.ok]),
    [
      ["bad-draft", false],
      ["hot-reload", true],
      ["live-debug", true],
    ],
  );
  const textOut = assertOk(runCliSync(dir, ["check-tools"])).stdout;
  assert.ok(textOut.includes("Tool gate disabled: tools_dir is empty."));
  assert.ok(textOut.includes("[draft] .sim/skill-drafts/live-debug.md -> .agents/skills/live-debug/SKILL.md: ready"));
  assert.ok(textOut.includes("[draft] .sim/skill-drafts/bad-draft.md: invalid draft:"));

  // Staged check with disabled tools_dir exits 0 without touching standalone drafts or requiring git
  const stagedRes = assertOk(runCliSync(dir, ["check-tools", "--staged", "--strict", "--json"]));
  const stagedJson = JSON.parse(stagedRes.stdout) as ToolReportDict;
  assert.equal(stagedJson.enabled, false);
  assert.equal(stagedJson.staged, true);
  assert.deepEqual(stagedJson.standalone_drafts, []);

  // Targeted promote of a valid standalone skill exits 0 even while an invalid sibling draft exists
  const singleRes = assertOk(runCliSync(dir, ["check-tools", "--promote", "--skill", "live-debug"]));
  assert.ok(singleRes.stdout.includes("Promoted .sim/skill-drafts/live-debug.md -> .agents/skills/live-debug/SKILL.md"));
  assert.equal(fs.readFileSync(path.join(dir, ".agents", "skills", "live-debug", "SKILL.md"), "utf8"), liveDebugDraft);

  // Bulk promote publishes remaining valid standalone draft (hot-reload) but fails on invalid bad-draft
  const bulkPartial = runCliSync(dir, ["check-tools", "--promote", "--json"]);
  assert.equal(bulkPartial.status, 1);
  const bulkJson = JSON.parse(bulkPartial.stdout) as ToolReportDict;
  assert.deepEqual(bulkJson.promoted, [
    { name: "hot-reload", from: ".sim/skill-drafts/hot-reload.md", to: ".agents/skills/hot-reload/SKILL.md" },
  ]);
  assert.equal(fs.readFileSync(path.join(dir, ".agents", "skills", "hot-reload", "SKILL.md"), "utf8"), hotReloadDraft);
  assert.equal(fs.existsSync(path.join(dir, ".agents", "skills", "bad-draft", "SKILL.md")), false);

  // Dismiss invalid draft cleans up .sim/skill-drafts/ completely
  assertOk(runCliSync(dir, ["check-tools", "--dismiss", "--skill", "bad-draft"]));
  assert.equal(fs.existsSync(draftsDir), false);
});

test("targeted standalone promote succeeds while unrelated tools_dir entry is undocumented unless --strict", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  setupProj(dir);
  makeTool(dir, "undoc.sh");

  const draftsDir = path.join(dir, SKILL_DRAFTS_DIR);
  fs.mkdirSync(draftsDir, { recursive: true });
  fs.writeFileSync(
    path.join(draftsDir, "client-api.md"),
    "---\nname: client-api\ndescription: Call localhost client debug HTTP API.\n---\n\n# client-api\n",
    "utf8",
  );

  // Targeted promote exits 0 despite unrelated undocumented tool in tools/
  const promo = assertOk(runCliSync(dir, ["check-tools", "--promote", "--skill", "client-api", "--json"]));
  const json = JSON.parse(promo.stdout) as ToolReportDict;
  assert.equal(json.ok, false);
  assert.deepEqual(json.promoted, [
    { name: "client-api", from: ".sim/skill-drafts/client-api.md", to: ".agents/skills/client-api/SKILL.md" },
  ]);
  assert.equal(fs.existsSync(draftsDir), false);

  // With --strict, targeted promote fails because tools/undoc.sh is still undocumented
  fs.mkdirSync(draftsDir, { recursive: true });
  fs.writeFileSync(
    path.join(draftsDir, "client-api.md"),
    "---\nname: client-api\ndescription: Call localhost client debug HTTP API (v2).\n---\n\n# client-api\n",
    "utf8",
  );
  const strictPromo = runCliSync(dir, ["check-tools", "--promote", "--skill", "client-api", "--strict"]);
  assert.equal(strictPromo.status, 1);
});

test("detects standalone manifest subprojects across ecosystems while ignoring Makefile, plain dirs, and top-level manifests", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  setupProj(dir);

  assert.equal(PROJECT_MANIFESTS.has("Makefile"), false);

  const manifestCases: Array<[string, string]> = [
    ["gradle-groovy", "build.gradle"],
    ["gradle-kts", "build.gradle.kts"],
    ["gradle-settings-groovy", "settings.gradle"],
    ["gradle-settings-kts", "settings.gradle.kts"],
    ["maven-tool", "pom.xml"],
    ["rust-inspector", "Cargo.toml"],
    ["go-dumper", "go.mod"],
    ["cmake-probe", "CMakeLists.txt"],
    ["meson-probe", "meson.build"],
    ["py-analyzer", "pyproject.toml"],
    ["node-viewer", "package.json"],
  ];

  assert.equal(manifestCases.length, PROJECT_MANIFESTS.size);
  for (const [subdir, manifest] of manifestCases) {
    assert.equal(PROJECT_MANIFESTS.has(manifest), true);
    const subPath = path.join(dir, "tools", subdir);
    fs.mkdirSync(subPath, { recursive: true });
    fs.writeFileSync(path.join(subPath, manifest), "# manifest\n", "utf8");
  }

  // Non-tool directories (including Sphinx-style docs/Makefile) and top-level non-script files stay ignored
  for (const [rel, body] of [
    ["tools/pyproject.toml", '[project]\nname = "meta"\n'],
    ["tools/package.json", '{"private":true}\n'],
    ["tools/Cargo.toml", '[workspace]\n'],
    ["tools/config.json", '{"version":1}\n'],
    ["tools/README.md", "# tools\n"],
    ["tools/AGENTS.md", "# notes\n"],
    ["tools/uv.lock", "version = 1\n"],
    ["tools/src/lib.py", "def f(): return 1\n"],
    ["tools/docs/Makefile", "html:\n\tsphinx-build . _build\n"],
    ["tools/tests/sample.py", "assert True\n"],
    ["tools/results/out.json", "{}\n"],
    ["tools/assets/logo.png", "png"],
  ]) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body, "utf8");
  }
  fs.mkdirSync(path.join(dir, "tools", "empty-dir"), { recursive: true });

  const report = checkWith(dir);
  assert.equal(report.ok, false);
  const expectedNames = manifestCases.map(([subdir]) => subdir).sort();
  assert.deepEqual(
    report.tools.map((x) => x.name),
    expectedNames,
  );

  // tools_ignore cleanly excludes manifest subprojects by exact name or glob
  const filtered = checkWith(dir, { tools_ignore: ["node-viewer", "gradle-settings-*"] });
  assert.deepEqual(
    filtered.tools.map((x) => x.name),
    expectedNames.filter((n) => n !== "node-viewer" && !n.startsWith("gradle-settings-")),
  );
});

test("check-tools --staged and draft promotion work end-to-end for Gradle and Cargo subprojects", (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  copyToyProject(dir, true);
  assertOk(runCliSync(dir, ["init"]));

  spawnSync("git", ["add", "."], { cwd: dir, encoding: "utf8" });
  spawnSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir, encoding: "utf8" });

  // Add Gradle and Cargo subprojects without any top-level executable files
  const gradleSrc = path.join(dir, "tools", "rtx-devtools", "src", "main", "java");
  fs.mkdirSync(gradleSrc, { recursive: true });
  fs.writeFileSync(path.join(dir, "tools", "rtx-devtools", "build.gradle.kts"), 'plugins { java }\n', "utf8");
  fs.writeFileSync(path.join(gradleSrc, "DevTools.java"), "public class DevTools {}\n", "utf8");

  const cargoSrc = path.join(dir, "tools", "shader-inspector", "src");
  fs.mkdirSync(cargoSrc, { recursive: true });
  fs.writeFileSync(path.join(dir, "tools", "shader-inspector", "Cargo.toml"), '[package]\nname = "shader-inspector"\n', "utf8");
  fs.writeFileSync(path.join(cargoSrc, "main.rs"), "fn main() {}\n", "utf8");

  // Stage only a nested Java file inside rtx-devtools -> --staged catches rtx-devtools and ignores unstaged shader-inspector
  spawnSync("git", ["add", "tools/rtx-devtools/src/main/java/DevTools.java"], { cwd: dir, encoding: "utf8" });
  const stagedFail = runCliSync(dir, ["check-tools", "--staged", "--strict", "--json"]);
  assert.equal(stagedFail.status, 1);
  const stagedReport = JSON.parse(stagedFail.stdout) as ToolReportDict;
  assert.equal(stagedReport.ok, false);
  assert.deepEqual(
    stagedReport.tools.map((x) => x.name),
    ["rtx-devtools"],
  );

  // Draft and promote skill for rtx-devtools -> --staged passes cleanly
  const draftsDir = path.join(dir, SKILL_DRAFTS_DIR);
  fs.mkdirSync(draftsDir, { recursive: true });
  fs.writeFileSync(
    path.join(draftsDir, "rtx-devtools.md"),
    "---\nname: rtx-devtools\ndescription: Build and run the Gradle devtools subproject.\n---\n\n# rtx-devtools\n",
    "utf8",
  );
  const promoGradle = assertOk(runCliSync(dir, ["check-tools", "--promote", "--skill", "rtx-devtools", "--json"]));
  const promoGradleJson = JSON.parse(promoGradle.stdout) as ToolReportDict;
  assert.equal(promoGradleJson.ok, false); // shader-inspector still undocumented in full tree
  assert.deepEqual(promoGradleJson.promoted, [
    { name: "rtx-devtools", from: ".sim/skill-drafts/rtx-devtools.md", to: ".agents/skills/rtx-devtools/SKILL.md" },
  ]);
  const stagedPass = assertOk(runCliSync(dir, ["check-tools", "--staged", "--strict"]));
  assert.match(stagedPass.stdout, /OK: 1 staged tool documented in tools\//);

  // Explicit --strict on single-skill promote still fails if other undocumented tools remain
  fs.mkdirSync(draftsDir, { recursive: true });
  fs.writeFileSync(
    path.join(draftsDir, "rtx-devtools.md"),
    "---\nname: rtx-devtools\ndescription: Build and run the Gradle devtools subproject (v2).\n---\n\n# rtx-devtools\n",
    "utf8",
  );
  const promoGradleStrict = runCliSync(dir, ["check-tools", "--promote", "--skill", "rtx-devtools", "--strict"]);
  assert.equal(promoGradleStrict.status, 1);

  // Draft and promote skill for shader-inspector -> full check-tools passes
  fs.mkdirSync(draftsDir, { recursive: true });
  fs.writeFileSync(
    path.join(draftsDir, "shader-inspector.md"),
    "---\nname: shader-inspector\ndescription: Inspect SPIR-V shaders with the Rust CLI subproject.\n---\n\n# shader-inspector\n",
    "utf8",
  );
  const promoCargo = assertOk(runCliSync(dir, ["check-tools", "--promote"]));
  assert.ok(promoCargo.stdout.includes("Promoted .sim/skill-drafts/shader-inspector.md -> .agents/skills/shader-inspector/SKILL.md"));
  assert.ok(promoCargo.stdout.includes("OK: 2 tools documented in tools/."));

  // Blank --skill fails cleanly instead of bulk-promoting all drafts
  fs.mkdirSync(draftsDir, { recursive: true });
  fs.writeFileSync(
    path.join(draftsDir, "extra-skill.md"),
    "---\nname: extra-skill\ndescription: Extra standalone skill.\n---\n\n# extra-skill\n",
    "utf8",
  );
  const emptySkillCli = runCliSync(dir, ["check-tools", "--promote", "--skill", "   "]);
  assert.equal(emptySkillCli.status, 2);
  assert.match(emptySkillCli.stderr, /--skill requires a non-empty draft name/);
  assert.equal(fs.existsSync(path.join(draftsDir, "extra-skill.md")), true);

  // Invalid tools_ignore glob (reversed range [z-a]) throws clean SimError, and leading-']' classes match properly
  assert.throws(
    () => discoverTools(dir, validateConfig({ tools_ignore: ["[z-a]"] })),
    /invalid tools_ignore glob pattern/,
  );
  const bracketDir = makeTempDir("sim-glob-bracket-");
  t.after(() => rmDir(bracketDir));
  fs.mkdirSync(path.join(bracketDir, "tools"), { recursive: true });
  fs.writeFileSync(path.join(bracketDir, "tools", "]a.sh"), "#!/bin/sh\n", { mode: 0o755 });
  fs.writeFileSync(path.join(bracketDir, "tools", "b.sh"), "#!/bin/sh\n", { mode: 0o755 });
  assert.deepEqual(
    discoverTools(bracketDir, validateConfig({ tools_ignore: ["[]a]*.sh"] })).map((x) => path.basename(x.relPath)),
    ["b.sh"],
  );

  // Indented '---' inside YAML block scalar does not prematurely terminate frontmatter
  const blockFm = [
    "---",
    "name: block-skill",
    "description: |",
    "  First line",
    "  ---",
    "  Second line after indented dashes",
    "---",
    "",
    "# Body",
  ].join("\n");
  const blockPath = path.join(bracketDir, "SKILL.md");
  fs.writeFileSync(blockPath, blockFm, "utf8");
  const blockRes = validateSkill(blockPath, "block-skill");
  assert.equal(blockRes.ok, true, blockRes.problem);
  assert.ok(blockRes.description.includes("Second line after indented dashes"));
});

test("check-tools validates direct standalone SKILL.md files in both full and --staged modes (including tools_dir='')", (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const dir = makeTempDir("sim-standalone-skill-check-");
  t.after(() => rmDir(dir));
  copyToyProject(dir, true);
  assertOk(runCliSync(dir, ["init", "--tools-dir", ""]));
  spawnSync("git", ["add", "."], { cwd: dir, encoding: "utf8" });
  spawnSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir, encoding: "utf8" });

  // Broken standalone SKILL.md staged -> check-tools --staged --strict fails even when tools_dir is ""
  const skillFile = path.join(dir, ".agents", "skills", "client-bridge", "SKILL.md");
  fs.mkdirSync(path.dirname(skillFile), { recursive: true });
  fs.writeFileSync(skillFile, "---\nname: wrong-stem\ndescription:\n---\n# broken\n", "utf8");
  spawnSync("git", ["add", ".agents/skills/client-bridge/SKILL.md"], { cwd: dir, encoding: "utf8" });

  const stagedFail = runCliSync(dir, ["check-tools", "--staged", "--strict"]);
  assert.equal(stagedFail.status, 1);
  assert.ok(stagedFail.stdout.includes("[FAIL] .agents/skills/client-bridge/SKILL.md:"));

  // Full check-tools also catches broken standalone skill
  const fullFail = runCliSync(dir, ["check-tools"]);
  assert.equal(fullFail.status, 1);
  assert.ok(fullFail.stdout.includes("[FAIL] .agents/skills/client-bridge/SKILL.md:"));

  // Fix frontmatter -> both --staged and full pass
  fs.writeFileSync(
    skillFile,
    "---\nname: client-bridge\ndescription: Talk to live client debug bridge.\n---\n# client-bridge\n",
    "utf8",
  );
  spawnSync("git", ["add", ".agents/skills/client-bridge/SKILL.md"], { cwd: dir, encoding: "utf8" });
  assertOk(runCliSync(dir, ["check-tools", "--staged", "--strict"]));
  assertOk(runCliSync(dir, ["check-tools"]));
});
