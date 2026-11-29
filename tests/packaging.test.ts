import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { apply, name as pluginName, skillsRoot } from "../src/index.js";
import { validateSkill } from "../src/tool-gate.js";
import { CLI_DIST, REPO } from "./helpers.js";

const ALLOWED_MANIFEST_KEYS = new Set(["name", "displayName", "description", "version", "suggestedPrompts", "logo"]);

test("root plugin.json satisfies strict manifest contract", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, "plugin.json"), "utf8")) as Record<string, unknown>;
  for (const key of Object.keys(manifest)) {
    assert.ok(ALLOWED_MANIFEST_KEYS.has(key), `unexpected plugin.json key: ${key}`);
  }
  assert.equal(manifest.name, "sim-harness");
  assert.equal(manifest.displayName, "SIM Harness");
  assert.ok(Array.isArray(manifest.suggestedPrompts));
  assert.ok(manifest.suggestedPrompts.length >= 1 && manifest.suggestedPrompts.length <= 3);
});

test("root package.json has zero runtime deps, sim bin, and DSH/Cordis metadata", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8")) as Record<string, unknown>;
  assert.equal(pkg.name, "sim-harness");
  assert.equal(pkg.type, "module");
  assert.deepEqual(pkg.bin, { sim: "./dist/cli.js" });
  const deps = (pkg.dependencies as Record<string, string> | undefined) ?? {};
  assert.deepEqual(deps, {}, "runtime dependencies must be empty");

  const dsh = pkg.dsh as { bundle?: { patch?: string }; skills?: string[] } | undefined;
  assert.equal(dsh?.bundle?.patch, "./cordis.patch.yml");
  assert.ok(Array.isArray(dsh?.skills) && dsh.skills.includes("./skills"));
  assert.ok(fs.existsSync(path.join(REPO, "cordis.patch.yml")));
  assert.ok(fs.readFileSync(path.join(REPO, "cordis.patch.yml"), "utf8").includes("sim-harness"));

  const cordis = pkg.cordis as { plugin?: string } | undefined;
  assert.equal(cordis?.plugin, "./dist/index.js");
});

test("dist/ contains clean zero-dependency ESM output and executable cli.js", () => {
  assert.ok(fs.existsSync(CLI_DIST), "dist/cli.js must be built");
  const cliText = fs.readFileSync(CLI_DIST, "utf8");
  assert.ok(cliText.startsWith("#!/usr/bin/env node\n"), "dist/cli.js must have node shebang");
  assert.ok((fs.statSync(CLI_DIST).mode & 0o111) !== 0, "dist/cli.js must be executable");

  const distFiles = fs.readdirSync(path.join(REPO, "dist")).filter((f) => f.endsWith(".js"));
  assert.ok(distFiles.length >= 5);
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

test("flat repo root has no legacy Python core/, adapters/, or hooks.json", () => {
  assert.equal(fs.existsSync(path.join(REPO, "core")), false);
  assert.equal(fs.existsSync(path.join(REPO, "adapters")), false);
  assert.equal(fs.existsSync(path.join(REPO, "hooks.json")), false);
  assert.equal(fs.existsSync(path.join(REPO, "bin")), false);
});

test("skills/sim/SKILL.md validates, includes pull-first + /sim onboard, and has neutral wording", () => {
  const skillPath = path.join(REPO, "skills", "sim", "SKILL.md");
  const res = validateSkill(skillPath, "sim");
  assert.equal(res.ok, true, res.problem);
  assert.ok(res.description.length <= 1024);
  assert.ok(res.description.includes("run `sim summary` at the start of a task"));

  const body = fs.readFileSync(skillPath, "utf8");
  assert.ok(body.includes("## Start of every task: `sim summary`"));
  assert.ok(body.includes("## /sim onboard"));
  assert.ok(body.includes("sim import"));
  assert.ok(body.includes("sim install-git-hook"));
  assert.ok(body.includes("sim check-tools --staged"));
  assert.ok(body.includes("--reopen"));
  assert.equal(body.includes("core/sim_cli.py"), false);
  assert.equal(body.includes("sim status"), false);
  assert.equal(body.includes("npx sim"), false);
  assert.ok(body.includes("dist/cli.js"));
});

test("Cordis/DSH apply() registers skills root safely", () => {
  assert.equal(pluginName, "sim-harness");
  assert.ok(fs.existsSync(path.join(skillsRoot(), "sim", "SKILL.md")));

  const added: string[] = [];
  apply({ skills: { addDir: (d) => added.push(d) } });
  assert.deepEqual(added, [skillsRoot()]);
  apply(undefined); // safe no-op
});

test("agy plugin validate --strict . passes with zero errors and warnings", (t) => {
  const probe = spawnSync("agy", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) {
    t.skip("agy CLI not installed");
    return;
  }
  const res = spawnSync("agy", ["plugin", "validate", "--strict", "."], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(res.status, 0, `agy plugin validate failed:\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
});
