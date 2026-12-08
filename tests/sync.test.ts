import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { DEFAULT_SYNC_TARGETS, defaultConfig, loadConfig, validateConfig, writeConfig } from "../src/config.js";
import { SimError, SyncError } from "../src/core/errors.js";
import {
  applyFenced,
  CHARS_PER_TOKEN,
  CONTEXT_TOKEN_LIMIT,
  contextWarnings,
  extractBlock,
  renderBlock,
  syncAll,
  syncTarget,
  TRUNCATE_BYTES,
} from "../src/sync/fenced-sync.js";
import { applyPreCommitHook, HOOK_END, HOOK_START, installGitHook, renderPreCommitBlock } from "../src/sync/hook.js";
import { configureVcs } from "../src/sync/vcs.js";
import {
  assertOk,
  CLI_DIST,
  copyToyProject,
  gitAvailable,
  initGitRepo,
  makeSkill,
  makeTempDir,
  makeTool,
  rmDir,
  runCliSync,
} from "./helpers.js";

const PROSE_BEFORE = "# My Project\n\nHand-written rules.\n\n";
const PROSE_AFTER = "\n## Footer\n\nMore prose after the block.\n";

function body(text = "hello"): string {
  return `## Title\n\n- ${text}\n`;
}

// --------------------------------------------------------------------------- pure block ops

test("applyFenced appends, replaces in-place, preserves CRLF, ignores code fences, and collapses duplicates", () => {
  assert.equal(
    applyFenced("# Notes\n\nkeep me\n", body()),
    "# Notes\n\nkeep me\n\n<!-- SIM:START -->\n## Title\n\n- hello\n<!-- SIM:END -->\n",
  );
  assert.equal(applyFenced("", body()), "<!-- SIM:START -->\n## Title\n\n- hello\n<!-- SIM:END -->\n");

  const original = PROSE_BEFORE + renderBlock(body("old")) + "\n" + PROSE_AFTER;
  const once = applyFenced(original, body("new"));
  assert.ok(once.startsWith(PROSE_BEFORE) && once.endsWith("\n" + PROSE_AFTER));
  assert.equal(applyFenced(once, body("new")), once);
  assert.equal(extractBlock(once), "## Title\n\n- new");

  // CRLF preservation
  const crlf = "# Win\r\n\r\n<!-- SIM:START -->\r\nold\r\n<!-- SIM:END -->\r\ntail\r\n";
  assert.equal(applyFenced(crlf, "a\nb"), "# Win\r\n\r\n<!-- SIM:START -->\r\na\r\nb\r\n<!-- SIM:END -->\r\ntail\r\n");

  // Inline mentions & code fences untouched
  const example = "# Doc\n\n```markdown\n<!-- SIM:START -->\nexample\n<!-- SIM:END -->\n```\n\n~~~\n<!-- SIM:START -->\n~~~\n";
  const fencedOut = applyFenced(example, body());
  assert.ok(fencedOut.startsWith(example));
  assert.equal(applyFenced(fencedOut, body()), fencedOut);

  // Unclosed code fence does not hide the real block
  const unclosed = "```\nstray fence\n" + renderBlock("old") + "\n";
  assert.equal(applyFenced(unclosed, "new"), "```\nstray fence\n" + renderBlock("new") + "\n");

  // Duplicates collapse to one
  const blk = renderBlock("old");
  assert.equal(
    applyFenced(`top\n${blk}\nmiddle\n${blk}\nbottom\n`, "new"),
    "top\n<!-- SIM:START -->\nnew\n<!-- SIM:END -->\nmiddle\nbottom\n",
  );

  // Unterminated block throws
  assert.throws(() => applyFenced("x\n<!-- SIM:START -->\nstuff\n", body()), SyncError);
});

// --------------------------------------------------------------------------- targets on disk

test("sync creates, updates, preserves prose byte-for-byte, writes through symlinks, and uses plain string sync_targets", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  assert.deepEqual(DEFAULT_SYNC_TARGETS, ["AGENTS.md"]);
  writeConfig(dir, defaultConfig("demo"));

  assert.deepEqual(syncAll(dir), [["AGENTS.md", "created"]]);
  assert.deepEqual(syncAll(dir), [["AGENTS.md", "unchanged"]]);

  const agents = path.join(dir, "AGENTS.md");
  fs.writeFileSync(agents, PROSE_BEFORE + renderBlock("stale") + "\n" + PROSE_AFTER, "utf8");
  assert.deepEqual(syncAll(dir), [["AGENTS.md", "updated"]]);
  const bytes = fs.readFileSync(agents);
  assert.deepEqual(syncAll(dir), [["AGENTS.md", "unchanged"]]);
  assert.deepEqual(fs.readFileSync(agents), bytes);

  // Multiple plain-string targets + canonical normalization & deduplication regardless of order
  const cfg = loadConfig(dir);
  cfg.sync_targets = ["./AGENTS.md", "AGENTS.md", "CLAUDE.md", "GEMINI.md"];
  const saved = writeConfig(dir, cfg);
  assert.deepEqual(saved.sync_targets, ["AGENTS.md", "CLAUDE.md", "GEMINI.md"]);
  assert.deepEqual(validateConfig({ sync_targets: ["docs//AGENTS.md", "docs/./AGENTS.md"] }).sync_targets, [
    "docs/AGENTS.md",
  ]);
  const res = Object.fromEntries(syncAll(dir, saved));
  assert.deepEqual(res, {
    "AGENTS.md": "unchanged",
    "CLAUDE.md": "created",
    "GEMINI.md": "created",
  });

  // Symlink write-through: actually updates target through symlink while preserving the symlink itself
  fs.unlinkSync(path.join(dir, "CLAUDE.md"));
  fs.symlinkSync("AGENTS.md", path.join(dir, "CLAUDE.md"));
  fs.writeFileSync(agents, PROSE_BEFORE + renderBlock("stale-via-symlink") + "\n" + PROSE_AFTER, "utf8");
  const symlinkRes = syncAll(dir, {
    ...saved,
    sync_targets: ["CLAUDE.md", "AGENTS.md"],
  });
  assert.deepEqual(symlinkRes, [
    ["CLAUDE.md", "updated"],
    ["AGENTS.md", "unchanged"],
  ]);
  assert.equal(fs.lstatSync(path.join(dir, "CLAUDE.md")).isSymbolicLink(), true);
  assert.equal(extractBlock(fs.readFileSync(agents, "utf8"))?.includes("stale-via-symlink"), false);
});

test("broken target does not block other targets and invalid sync_targets are rejected", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  const cfg = writeConfig(dir, {
    ...defaultConfig("demo"),
    sync_targets: ["CLAUDE.md", "AGENTS.md"],
  });
  fs.writeFileSync(path.join(dir, "CLAUDE.md"), "<!-- SIM:START -->\nhalf\n", "utf8");
  assert.throws(
    () => syncAll(dir, cfg),
    (err: unknown) =>
      err instanceof SyncError &&
      err.results?.[1]?.[0] === "AGENTS.md" &&
      err.results?.[1]?.[1] === "created" &&
      err.results?.[0]?.[1]?.startsWith("error:") === true,
  );
  assert.ok(extractBlock(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8")) !== null);

  for (const bad of [
    "/etc/passwd",
    "../escape.md",
    ".",
    "./",
    "docs/",
    "docs/.",
    "a/b/.",
    "C:/AGENTS.md",
    "C:\\AGENTS.md",
    "",
    "   ",
  ]) {
    assert.throws(() => validateConfig({ sync_targets: [bad] }), SimError, `validateConfig must reject ${bad}`);
    assert.throws(() => syncTarget(dir, bad, body()), SimError, `syncTarget must reject ${bad}`);
  }
  assert.equal(fs.existsSync(path.join(dir, "docs")), false, "rejected directory targets must not create files");
  assert.throws(() => validateConfig({ sync_targets: [{ path: "AGENTS.md", mode: "fenced" }] }), SimError);
});

// --------------------------------------------------------------------------- instruction-file size warnings

test("contextWarnings checks UTF-8 bytes, peer instruction files + configured targets, symlink dedup, and ignores rules dirs", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  const cfg = writeConfig(dir, defaultConfig("demo"));

  // Exact 24,000-byte boundary
  const agents = path.join(dir, "AGENTS.md");
  fs.writeFileSync(agents, Buffer.alloc(TRUNCATE_BYTES, "a"));
  assert.deepEqual(contextWarnings(dir, cfg), []);

  // UTF-8 multibyte: 9,000 * 3 bytes = 27,000 bytes > 24,000 bytes
  fs.writeFileSync(agents, "中".repeat(9000), "utf8");
  let msgs = contextWarnings(dir, cfg);
  assert.equal(msgs.length, 1);
  assert.ok(msgs[0].includes("AGENTS.md is 27.0 KB (> 24 KB / 24,000 bytes)"));
  assert.equal(msgs[0].includes("Antigravity"), false);
  fs.unlinkSync(agents);

  // Symlinks between peer files (AGENTS.md / CLAUDE.md / GEMINI.md) are not double-counted
  const noTargetsCfg = { ...cfg, sync_targets: [] };
  const half = Math.floor((CONTEXT_TOKEN_LIMIT * CHARS_PER_TOKEN) / 2) + 100;
  fs.writeFileSync(agents, "a".repeat(half), "utf8");
  fs.symlinkSync("AGENTS.md", path.join(dir, "CLAUDE.md"));
  fs.symlinkSync("AGENTS.md", path.join(dir, "GEMINI.md"));
  assert.deepEqual(contextWarnings(dir, noTargetsCfg), []);

  // Distinct CLAUDE.md pushes aggregate over 20k tokens
  fs.unlinkSync(path.join(dir, "CLAUDE.md"));
  fs.writeFileSync(path.join(dir, "CLAUDE.md"), "c".repeat(half), "utf8");
  msgs = contextWarnings(dir, noTargetsCfg);
  assert.equal(msgs.length, 1);
  assert.ok(msgs[0].includes("Instruction files (AGENTS.md, CLAUDE.md) total ~"));
  assert.equal(msgs[0].includes("rules"), false);
  assert.equal(msgs[0].includes("Antigravity"), false);

  // Configured custom sync_targets are also counted toward aggregate tokens (deduplicated via realpath)
  fs.unlinkSync(path.join(dir, "CLAUDE.md"));
  fs.unlinkSync(path.join(dir, "GEMINI.md"));
  const customFile = path.join(dir, "docs", "INSTRUCTIONS.md");
  fs.mkdirSync(path.dirname(customFile), { recursive: true });
  fs.writeFileSync(customFile, "b".repeat(half), "utf8");
  const customCfg = { ...cfg, sync_targets: ["docs/INSTRUCTIONS.md"] };
  msgs = contextWarnings(dir, customCfg);
  assert.ok(
    msgs.some((m) => m.includes("Instruction files (AGENTS.md, docs/INSTRUCTIONS.md) total ~") && m.includes("20000")),
  );

  // Arbitrary markdown files outside peer instruction files and sync_targets are not scanned
  fs.unlinkSync(agents);
  fs.unlinkSync(customFile);
  const strayRules = path.join(dir, ".agents", "rules");
  fs.mkdirSync(strayRules, { recursive: true });
  const huge = "x".repeat(CONTEXT_TOKEN_LIMIT * CHARS_PER_TOKEN + 1000);
  fs.writeFileSync(path.join(strayRules, "always.md"), `---\ntrigger: always_on\n---\n${huge}`);
  assert.deepEqual(contextWarnings(dir, noTargetsCfg), []);
});

// --------------------------------------------------------------------------- VCS mode

test("local VCS mode excludes .sim/ idempotently without touching .gitignore, and tracked restores it", (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  initGitRepo(dir);
  fs.writeFileSync(path.join(dir, ".gitignore"), "build/\n", "utf8");

  const msgs = configureVcs(dir, "local");
  assert.ok(msgs.some((m) => m.includes("added .sim/")));
  assert.deepEqual(configureVcs(dir, "local"), []);
  assert.equal(fs.readFileSync(path.join(dir, ".gitignore"), "utf8"), "build/\n");

  const excludePath = path.join(dir, ".git", "info", "exclude");
  assert.equal(
    fs
      .readFileSync(excludePath, "utf8")
      .split("\n")
      .filter((l) => l === ".sim/").length,
    1,
  );

  const rem = configureVcs(dir, "tracked");
  assert.ok(rem.some((m) => m.includes("removed")));
  assert.equal(fs.readFileSync(excludePath, "utf8").includes(".sim/"), false);
});

// --------------------------------------------------------------------------- install-git-hook

test("install-git-hook preserves existing hook, is idempotent, and enforces staged-only tool gate on real git commit", (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  copyToyProject(dir, true);
  assertOk(runCliSync(dir, ["init"]));

  // Pre-existing user pre-commit hook that writes a marker file to prove it still executes
  const hookPath = path.join(dir, ".git", "hooks", "pre-commit");
  const markerPath = path.join(dir, ".existing-hook-ran");
  const existingHook = `#!/bin/sh\necho "existing-ok" > "${markerPath}"\n`;
  fs.writeFileSync(hookPath, existingHook, "utf8");
  fs.chmodSync(hookPath, 0o755);

  // Install hook via `sim init --install-git-hook` -> updated, preserves shebang + existing hook lines
  const r1 = assertOk(runCliSync(dir, ["init", "--install-git-hook"]));
  assert.match(r1.stdout, /pre-commit.*\(updated\)/);
  const hookText1 = fs.readFileSync(hookPath, "utf8");
  assert.ok(hookText1.startsWith("#!/bin/sh\n"));
  assert.ok(hookText1.includes(`echo "existing-ok" > "${markerPath}"`));
  assert.ok(hookText1.includes(HOOK_START));
  assert.ok(hookText1.includes("check-tools --staged --strict"));
  assert.ok(hookText1.includes(HOOK_END));

  // Idempotent second run -> unchanged, only one block
  const r2 = assertOk(runCliSync(dir, ["init", "--install-git-hook"]));
  assert.match(r2.stdout, /\(unchanged\)/);
  assert.equal(fs.readFileSync(hookPath, "utf8"), hookText1);
  assert.equal(hookText1.split(HOOK_START).length - 1, 1);

  const hookEnv = { ...process.env, SIM_CLI_PATH: CLI_DIST };

  // 1. Leave an UNSTAGED undocumented WIP tool in tools/, stage only README.md -> git commit MUST SUCCEED!
  makeTool(dir, "wip-local.py", "print('wip')\n");
  spawnSync("git", ["add", "README.md", "AGENTS.md", ".sim/"], { cwd: dir, encoding: "utf8" });
  const c1 = spawnSync("git", ["commit", "-m", "unrelated commit with unstaged wip tool"], {
    cwd: dir,
    env: hookEnv,
    encoding: "utf8",
  });
  assert.equal(c1.status, 0, `expected commit to succeed:\nstdout: ${c1.stdout}\nstderr: ${c1.stderr}`);
  assert.equal(fs.readFileSync(markerPath, "utf8").trim(), "existing-ok"); // existing hook preserved and ran!

  // 2. Stage an UNDOCUMENTED tool in tools/ -> git commit MUST BE BLOCKED!
  makeTool(dir, "bad-staged.sh");
  spawnSync("git", ["add", "tools/bad-staged.sh"], { cwd: dir, encoding: "utf8" });
  const c2 = spawnSync("git", ["commit", "-m", "attempt commit with undocumented tool"], {
    cwd: dir,
    env: hookEnv,
    encoding: "utf8",
  });
  assert.notEqual(c2.status, 0, "expected pre-commit hook to reject undocumented staged tool");
  assert.match(c2.stdout + c2.stderr, /\[FAIL\] tools\/bad-staged\.sh: missing/);

  // 3. Add matching SKILL.md and commit -> MUST SUCCEED (even while unstaged wip-local.py still exists!)
  makeSkill(dir, "bad-staged", "Now documented");
  spawnSync("git", ["add", ".agents/skills/bad-staged/SKILL.md"], { cwd: dir, encoding: "utf8" });
  const c3 = spawnSync("git", ["commit", "-m", "commit documented tool"], {
    cwd: dir,
    env: hookEnv,
    encoding: "utf8",
  });
  assert.equal(c3.status, 0, `expected commit to succeed:\nstdout: ${c3.stdout}\nstderr: ${c3.stderr}`);
});

test("install-git-hook creates executable hook cleanly when none exists and supports monorepo subdirs", (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  initGitRepo(dir);
  const sub = path.join(dir, "packages", "app");
  fs.mkdirSync(sub, { recursive: true });
  writeConfig(sub, defaultConfig("app"));

  const res = installGitHook(sub);
  assert.equal(res.status, "created");
  const st = fs.statSync(res.path);
  assert.ok((st.mode & 0o111) !== 0, "hook must be executable");
  const text = fs.readFileSync(res.path, "utf8");
  assert.ok(text.startsWith("#!/bin/sh\n"));
  assert.ok(text.includes("-C 'packages/app' check-tools --staged --strict"));
});

test("install-git-hook runs before exit 0 / exec hooks, rejects non-shell hooks, and handles spaces/quotes", (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const base = makeTempDir("sim space 'q' ");
  t.after(() => rmDir(base));
  initGitRepo(base);

  const app = path.join(base, "packages", "my app");
  fs.mkdirSync(app, { recursive: true });
  writeConfig(app, { ...defaultConfig("my app"), tools_dir: "scripts/my tools" });

  // 1. Existing hook ending with `exit 0` must still run SIM check before exiting
  const hookPath = path.join(base, ".git", "hooks", "pre-commit");
  const markerPath = path.join(base, ".exit0-hook-ran");
  fs.writeFileSync(hookPath, `#!/bin/sh\necho "ran" > "${markerPath}"\nexit 0\n`, "utf8");
  fs.chmodSync(hookPath, 0o755);

  const res = installGitHook(app);
  assert.equal(res.status, "updated");

  const hookEnv = { ...process.env, SIM_CLI_PATH: CLI_DIST };
  makeTool(app, "helper.sh", "#!/bin/sh\necho ok\n", { toolsDir: "scripts/my tools" });
  spawnSync("git", ["add", "packages/my app/scripts/my tools/helper.sh"], { cwd: base, encoding: "utf8" });

  const blocked = spawnSync("git", ["commit", "-m", "blocked by sim despite exit 0"], {
    cwd: base,
    env: hookEnv,
    encoding: "utf8",
  });
  assert.notEqual(blocked.status, 0, "hook ending with exit 0 must still block undocumented staged tool");
  assert.match(blocked.stdout + blocked.stderr, /\[FAIL\] scripts\/my tools\/helper\.sh: missing/);
  assert.equal(fs.existsSync(markerPath), false);

  makeSkill(app, "helper", "Documented helper");
  spawnSync("git", ["add", "packages/my app/.agents/skills/helper/SKILL.md"], { cwd: base, encoding: "utf8" });
  const passed = spawnSync("git", ["commit", "-m", "passes both sim and existing hook"], {
    cwd: base,
    env: hookEnv,
    encoding: "utf8",
  });
  assert.equal(passed.status, 0, `expected commit to pass:\n${passed.stdout}\n${passed.stderr}`);
  assert.equal(fs.readFileSync(markerPath, "utf8").trim(), "ran");

  // 2. Non-shell hook (e.g. python3) is rejected cleanly without modifying the hook file
  const pyHook = "#!/usr/bin/env python3\nprint('python hook')\n";
  fs.writeFileSync(hookPath, pyHook, "utf8");
  assert.throws(
    () => installGitHook(app),
    (err: unknown) => err instanceof SimError && err.message.includes("non-shell interpreter"),
  );
  assert.equal(fs.readFileSync(hookPath, "utf8"), pyHook);

  // 3. Duplicate fenced blocks collapse cleanly to one
  const blk = renderPreCommitBlock({ projectRel: "packages/my app" });
  const dup = `#!/usr/bin/env bash\n\n${blk}\n\necho mid\n\n${blk}\n\necho end\n`;
  const collapsed = applyPreCommitHook(dup, blk);
  assert.equal(collapsed.split(HOOK_START).length - 1, 1);
  assert.ok(collapsed.includes("echo mid") && collapsed.includes("echo end"));
});
