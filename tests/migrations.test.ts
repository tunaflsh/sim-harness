import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import {
  assertHarnessVersionCurrent,
  compareSemver,
  CONFIG_VERSION,
  extractChangelogSections,
  parseSemver,
  VERSION,
} from "../src/index.js";
import { executeSimTool } from "../src/mcp.js";
import { assertOk, copyToyProject, makeTempDir, rmDir, runCliSync } from "./helpers.js";

test("parseSemver, compareSemver, and extractChangelogSections slice intervening major, minor, and patch notes", () => {
  assert.deepEqual(parseSemver("2.0.0"), [2, 0, 0]);
  assert.deepEqual(parseSemver("10.2.15"), [10, 2, 15]);
  assert.equal(parseSemver("2.0"), null);
  assert.equal(parseSemver("v2.0.0"), null);

  assert.equal(compareSemver("1.0.0", "2.0.0"), -1);
  assert.equal(compareSemver("2.0.0", "2.0.1"), -1);
  assert.equal(compareSemver("2.0.1", "2.1.0"), -1);
  assert.equal(compareSemver("2.1.0", "2.1.0"), 0);
  assert.equal(compareSemver("2.1.0", "2.0.9"), 1);

  const sample = [
    "# Changelog",
    "",
    "## [2.2.0] - 2026-12-20",
    "- Minor feature C.",
    "",
    "## [2.1.0] - 2026-12-18",
    "- Minor feature B.",
    "",
    "## [2.0.1] - 2026-12-15",
    "- Patch fix A.",
    "",
    "## [2.0.0] - 2026-12-13",
    "- Major release 2.0.0.",
    "",
    "## [1.0.0] - 2026-12-10",
    "- Initial release.",
  ].join("\n");

  const patchOnly = extractChangelogSections(sample, "2.0.0", "2.0.1");
  assert.ok(patchOnly.includes("## [2.0.1]") && patchOnly.includes("Patch fix A."));
  assert.equal(patchOnly.includes("## [2.0.0]"), false);
  assert.equal(patchOnly.includes("## [2.1.0]"), false);

  const multiHop = extractChangelogSections(sample, "2.0.0", "2.2.0");
  assert.ok(multiHop.includes("## [2.2.0]"));
  assert.ok(multiHop.includes("## [2.1.0]"));
  assert.ok(multiHop.includes("## [2.0.1]"));
  assert.equal(multiHop.includes("## [2.0.0]"), false);
  assert.equal(multiHop.includes("## [1.0.0]"), false);

  assert.equal(extractChangelogSections(sample, "2.0.0", "2.0.0"), "");
});

test("legacy v1.0.0 repo blocks all non-init MCP and CLI calls with migration hint + CHANGELOG until init upgrades it", async (t) => {
  const dir = makeTempDir("sim-migrate-v1-");
  t.after(() => rmDir(dir));
  copyToyProject(dir, true);

  // Seed a legacy v1.0.0 .sim/config.json (version: 1, no harness_version) and ledger
  fs.mkdirSync(path.join(dir, ".sim"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".sim", "config.json"),
    JSON.stringify(
      {
        version: 1,
        tools_dir: "tools",
        skills_dir: ".agents/skills",
        tool_gate_mode: "enforce",
        tools_ignore: [],
        summary_budget_chars: 16000,
        vcs_mode: "tracked",
        sync_targets: ["AGENTS.md"],
        queue_rule: "",
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, ".sim", "ledger.json"),
    JSON.stringify({ version: 1, next_id: 1, problems: [] }, null, 2) + "\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "AGENTS.md"),
    "# Repo Notes\n\n<!-- SIM:START -->\n## SIM Instructions\n\n2. Queue via `queue`.\n<!-- SIM:END -->\n",
    "utf8",
  );

  // Every non-init MCP tool errors with migration guidance and CHANGELOG [2.0.0]
  for (const [tool, args] of [
    ["summary", { cwd: dir }],
    ["find", { cwd: dir, query: "test" }],
    ["check_tools", { cwd: dir }],
    ["record", { cwd: dir, name: "X", what: "Y" }],
    ["propose", { cwd: dir, status: true }],
    ["select", { cwd: dir, dismiss_all: true }],
    ["archive", { cwd: dir, id: "P1" }],
    ["consolidate", { cwd: dir, sources: ["P1"], name: "New" }],
  ] as const) {
    const res = await executeSimTool(tool, { ...args });
    assert.equal(res.isError, true, `${tool} must error on outdated repo`);
    assert.ok(
      res.text.includes(`sim-harness updated from v1.0.0 (pre-2.0.0 config) to v${VERSION}`),
      `${tool}: unexpected header: ${res.text}`,
    );
    assert.ok(res.text.includes("repository migration required"), `${tool}: missing migration header`);
    assert.ok(res.text.includes(`## [${VERSION}]`), `${tool}: missing CHANGELOG [${VERSION}] section`);
    assert.ok(res.text.includes("## [2.0.0]"), `${tool}: missing CHANGELOG [2.0.0] section`);
    assert.ok(res.text.includes("Unified `queue` and `promote` into `record`"), `${tool}: missing breaking notes`);
  }

  // Non-init CLI commands also fail with migration hint + CHANGELOG
  for (const argv of [["summary"], ["check-tools"], ["stats"]]) {
    const cliRes = runCliSync(dir, argv);
    assert.equal(cliRes.status, 2, `sim ${argv.join(" ")} must exit 2 on outdated repo`);
    assert.ok(cliRes.stderr.includes("repository migration required"), cliRes.stderr);
    assert.ok(cliRes.stderr.includes("## [2.0.0]"), cliRes.stderr);
  }

  // Running init upgrades config.json, refreshes AGENTS.md, preserves ledger, and emits release notes
  const initRes = await executeSimTool("init", { cwd: dir });
  assert.equal(Boolean(initRes.isError), false, initRes.text);
  assert.ok(initRes.text.includes(`upgraded: v1.0.0 -> v${VERSION}`), initRes.text);
  assert.ok(initRes.text.includes("## [2.0.0]"), initRes.text);
  assert.ok(initRes.text.includes("kept existing"), initRes.text);

  const upgradedCfg = JSON.parse(fs.readFileSync(path.join(dir, ".sim", "config.json"), "utf8")) as {
    version: number;
    harness_version: string;
  };
  assert.equal(upgradedCfg.version, CONFIG_VERSION);
  assert.equal(upgradedCfg.harness_version, VERSION);
  assert.ok(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8").includes("via `record`"));

  // Subsequent MCP and CLI calls succeed cleanly with zero migration overhead
  const sumAfter = await executeSimTool("summary", { cwd: dir });
  assert.equal(Boolean(sumAfter.isError), false, sumAfter.text);
  assert.equal(sumAfter.text.includes("migration required"), false);
  assertOk(runCliSync(dir, ["summary"]));
});

test("patch-level updates trigger migration gate with patch notes and newer repos refuse downgrade", async (t) => {
  const dir = makeTempDir("sim-migrate-patch-");
  t.after(() => rmDir(dir));
  copyToyProject(dir, false);
  assertOk(runCliSync(dir, ["init"]));

  // Patch bump simulation (current VERSION repo on hypothetical next patch harness)
  const [maj, min, pat] = parseSemver(VERSION)!;
  const nextPatch = `${maj}.${min}.${pat + 1}`;
  const fakeChangelog = `## [${nextPatch}] - 2026-12-16\n\n### Fixed\n- Fixed lock timeout retry jitter.\n`;
  assert.throws(
    () => assertHarnessVersionCurrent(dir, undefined, { currentVersion: nextPatch, changelogText: fakeChangelog }),
    (err: unknown) =>
      err instanceof Error &&
      err.message.includes(`sim-harness updated from v${VERSION} to v${nextPatch}`) &&
      err.message.includes("Fixed lock timeout retry jitter."),
  );

  // Newer repo (99.0.0) blocks all tools and refuses downgrade on init (unless --force)
  const cfgPath = path.join(dir, ".sim", "config.json");
  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
  cfg.harness_version = "99.0.0";
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");

  const newerSummary = await executeSimTool("summary", { cwd: dir });
  assert.equal(newerSummary.isError, true);
  assert.match(newerSummary.text, /uses sim-harness v99\.0\.0, which is newer than the installed sim-harness/);

  const downgradeInit = await executeSimTool("init", { cwd: dir });
  assert.equal(downgradeInit.isError, true);
  assert.match(downgradeInit.text, /cannot downgrade repository from sim-harness v99\.0\.0/);

  // CLI --force explicitly overrides downgrade block
  const forced = assertOk(runCliSync(dir, ["init", "--force"]));
  assert.ok(forced.stdout.includes("Initialized sim-harness"));
  const resetCfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as { harness_version: string };
  assert.equal(resetCfg.harness_version, VERSION);
});
