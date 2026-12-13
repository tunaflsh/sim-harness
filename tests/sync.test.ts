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
import {
  configureVcs,
  EXCLUDE_COMMENT,
  EXCLUDE_LINE,
  TRANSIENT_EXCLUDE_COMMENT,
  TRANSIENT_EXCLUDE_LINES,
} from "../src/sync/vcs.js";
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

test("applyFenced prepends at top (after YAML frontmatter), replaces in-place, preserves CRLF, ignores code fences, and collapses duplicates", () => {
  assert.equal(
    applyFenced("# Notes\n\nkeep me\n", body()),
    "<!-- SIM:START -->\n## Title\n\n- hello\n<!-- SIM:END -->\n\n# Notes\n\nkeep me\n",
  );
  assert.equal(applyFenced("", body()), "<!-- SIM:START -->\n## Title\n\n- hello\n<!-- SIM:END -->\n");

  // Leading YAML frontmatter is preserved above the prepended SIM block (idempotent on re-run)
  const withFrontmatter = "---\ntrigger: always_on\n---\n\n# Rules\n\nkeep me\n";
  const fmOut = applyFenced(withFrontmatter, body());
  assert.equal(
    fmOut,
    "---\ntrigger: always_on\n---\n\n<!-- SIM:START -->\n## Title\n\n- hello\n<!-- SIM:END -->\n\n# Rules\n\nkeep me\n",
  );
  assert.equal(applyFenced(fmOut, body()), fmOut);

  const original = PROSE_BEFORE + renderBlock(body("old")) + "\n" + PROSE_AFTER;
  const once = applyFenced(original, body("new"));
  assert.ok(once.startsWith(PROSE_BEFORE) && once.endsWith("\n" + PROSE_AFTER));
  assert.equal(applyFenced(once, body("new")), once);
  assert.equal(extractBlock(once), "## Title\n\n- new");

  // CRLF preservation
  const crlf = "# Win\r\n\r\n<!-- SIM:START -->\r\nold\r\n<!-- SIM:END -->\r\ntail\r\n";
  assert.equal(applyFenced(crlf, "a\nb"), "# Win\r\n\r\n<!-- SIM:START -->\r\na\r\nb\r\n<!-- SIM:END -->\r\ntail\r\n");

  // Inline mentions & code fences untouched while prepending real block at top
  const example = "# Doc\n\n```markdown\n<!-- SIM:START -->\nexample\n<!-- SIM:END -->\n```\n\n~~~\n<!-- SIM:START -->\n~~~\n";
  const fencedOut = applyFenced(example, body());
  assert.ok(fencedOut.startsWith(renderBlock(body()) + "\n\n"));
  assert.ok(fencedOut.endsWith(example));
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
  writeConfig(dir, defaultConfig());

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
    ...defaultConfig(),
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
  const cfg = writeConfig(dir, defaultConfig());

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

test("VCS modes manage .git/info/exclude idempotently without touching .gitignore (local, tracked, user .sim/, monorepo)", (t) => {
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
      .filter((l) => l === EXCLUDE_LINE).length,
    1,
  );

  // Switching to tracked removes .sim/ and idempotently excludes transient SIM runtime state
  const rem = configureVcs(dir, "tracked");
  assert.ok(rem.some((m) => m.includes("removed")));
  assert.ok(rem.some((m) => m.includes(".sim/queue.json") && m.includes(".sim/proposals.json") && m.includes(".sim/.lock")));
  assert.deepEqual(configureVcs(dir, "tracked"), []);
  const trackedExclude = fs.readFileSync(excludePath, "utf8");
  assert.equal(trackedExclude.split("\n").includes(EXCLUDE_LINE), false);
  assert.equal(trackedExclude.includes(EXCLUDE_COMMENT), false);
  assert.ok(trackedExclude.includes(TRANSIENT_EXCLUDE_COMMENT));
  for (const line of TRANSIENT_EXCLUDE_LINES) {
    assert.equal(
      trackedExclude.split("\n").filter((l) => l === line).length,
      1,
      `expected single ${line} entry in .git/info/exclude`,
    );
  }
  assert.equal(fs.readFileSync(path.join(dir, ".gitignore"), "utf8"), "build/\n");

  // Switching back to local removes the transient block and restores .sim/ idempotently
  const backLocal = configureVcs(dir, "local");
  assert.ok(backLocal.some((m) => m.includes("added .sim/")));
  assert.deepEqual(configureVcs(dir, "local"), []);
  const localExclude = fs.readFileSync(excludePath, "utf8");
  assert.ok(localExclude.split("\n").includes(EXCLUDE_LINE));
  assert.equal(localExclude.includes(TRANSIENT_EXCLUDE_COMMENT), false);
  for (const line of TRANSIENT_EXCLUDE_LINES) {
    assert.equal(localExclude.includes(line), false);
  }

  // Monorepo subdir prefixes transient exclude paths relative to git toplevel
  const sub = path.join(dir, "packages", "app");
  fs.mkdirSync(sub, { recursive: true });
  configureVcs(dir, "tracked");
  const subMsgs = configureVcs(sub, "tracked");
  assert.ok(subMsgs.some((m) => m.includes("packages/app/.sim/queue.json")));
  assert.deepEqual(configureVcs(sub, "tracked"), []);
  const monorepoExclude = fs.readFileSync(excludePath, "utf8");
  assert.ok(monorepoExclude.split("\n").includes("packages/app/.sim/queue.json"));
  assert.ok(monorepoExclude.split("\n").includes("packages/app/.sim/proposals.json"));
  assert.ok(monorepoExclude.split("\n").includes("packages/app/.sim/.lock"));
  assert.ok(monorepoExclude.split("\n").includes("packages/app/.sim/skill-drafts/"));
  assert.ok(monorepoExclude.split("\n").includes(".sim/queue.json"));
  assert.ok(monorepoExclude.split("\n").includes(".sim/proposals.json"));
  assert.ok(monorepoExclude.split("\n").includes(".sim/skill-drafts/"));

  // User-written .sim/ entry is left untouched in tracked mode without warning-free clobbering
  fs.writeFileSync(excludePath, ".sim/\n", "utf8");
  const userMsgs = configureVcs(dir, "tracked");
  assert.ok(userMsgs.some((m) => m.includes("not added by sim-harness")));
  assert.equal(fs.readFileSync(excludePath, "utf8"), ".sim/\n");
});

test("tracked mode keeps git status clean after sim queue while tracking .sim/config.json and .sim/ledger.json", (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  copyToyProject(dir, true);

  assertOk(runCliSync(dir, ["init"]));
  const addRes = spawnSync("git", ["add", "-A"], { cwd: dir, encoding: "utf8" });
  assert.equal(addRes.status, 0, addRes.stderr);
  const commitRes = spawnSync("git", ["commit", "-m", "chore: init sim"], { cwd: dir, encoding: "utf8" });
  assert.equal(commitRes.status, 0, commitRes.stderr);

  // Confirm .sim/config.json and .sim/ledger.json are tracked, while .sim/.lock is excluded
  const trackedFiles = spawnSync("git", ["ls-files", "--", ".sim"], { cwd: dir, encoding: "utf8" }).stdout.trim().split("\n");
  assert.deepEqual(trackedFiles.sort(), [".sim/config.json", ".sim/ledger.json"]);

  // Make a clean code commit and queue it via CLI; .sim/queue.json exists on disk but git status stays clean
  fs.writeFileSync(path.join(dir, "app.txt"), "fixed\n", "utf8");
  spawnSync("git", ["add", "app.txt"], { cwd: dir, encoding: "utf8" });
  assert.equal(spawnSync("git", ["commit", "-m", "fix: app"], { cwd: dir, encoding: "utf8" }).status, 0);

  assertOk(
    runCliSync(dir, [
      "record",
      "--name",
      "Dirty queue regression",
      "--what",
      "Queued fix in tracked mode",
      "--predicted",
      "Working tree remains clean",
    ]),
  );

  assert.equal(fs.existsSync(path.join(dir, ".sim", "queue.json")), true);
  // Scratchpad worker drafts in .sim/skill-drafts/ also stay invisible to git status and git add -A
  const draftsDir = path.join(dir, ".sim", "skill-drafts");
  fs.mkdirSync(draftsDir, { recursive: true });
  fs.writeFileSync(
    path.join(draftsDir, "probe.md"),
    "---\nname: probe\ndescription: Probe helper\n---\n\n# probe\n",
    "utf8",
  );
  const status = spawnSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" });
  assert.equal(status.status, 0, status.stderr);
  assert.equal(status.stdout.trim(), "", `expected clean git status after sim queue and draft, got:\n${status.stdout}`);
  const addDrafts = spawnSync("git", ["add", "-A"], { cwd: dir, encoding: "utf8" });
  assert.equal(addDrafts.status, 0, addDrafts.stderr);
  const stagedAfterAdd = spawnSync("git", ["diff", "--cached", "--name-only"], { cwd: dir, encoding: "utf8" });
  assert.equal(stagedAfterAdd.stdout.trim(), "", "git add -A must not stage .sim/skill-drafts/");

  // Whereas tracked .sim/ledger.json still shows up in git status if edited
  const ledgerFile = path.join(dir, ".sim", "ledger.json");
  fs.writeFileSync(ledgerFile, fs.readFileSync(ledgerFile, "utf8") + "\n", "utf8");
  const ledgerStatus = spawnSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" });
  assert.equal(ledgerStatus.stdout.trim(), "M .sim/ledger.json");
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

  // 1. Leave an UNSTAGED undocumented WIP tool in tools/, stage non-tool files -> git commit MUST SUCCEED!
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
  writeConfig(sub, defaultConfig());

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
  writeConfig(app, { ...defaultConfig(), tools_dir: "scripts/my tools" });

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

test("safeRelpath/syncTarget blocks dangling symlink escapes while preserving chained in-repo symlinks", (t) => {
  const dir = makeTempDir("sim-symlink-guard-");
  const outside = makeTempDir("sim-outside-");
  t.after(() => {
    rmDir(dir);
    rmDir(outside);
  });

  // Dangling symlink pointing outside project root must be rejected (never create outside file)
  const escapedTarget = path.join(outside, "pwned.md");
  fs.symlinkSync(escapedTarget, path.join(dir, "AGENTS.md"));
  assert.throws(() => syncTarget(dir, "AGENTS.md", "body"), /escapes the project root/);
  assert.equal(fs.existsSync(escapedTarget), false);

  // Chained symlink inside project root writes through to the final target without destroying the intermediate link
  fs.unlinkSync(path.join(dir, "AGENTS.md"));
  fs.symlinkSync("AGENTS.md", path.join(dir, "LINK2.md"));
  fs.symlinkSync("LINK2.md", path.join(dir, "CLAUDE.md"));
  const status = syncTarget(dir, "CLAUDE.md", "SIM block");
  assert.equal(status, "created");
  assert.equal(fs.lstatSync(path.join(dir, "CLAUDE.md")).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(path.join(dir, "LINK2.md")).isSymbolicLink(), true);
  assert.ok(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8").includes("SIM block"));
});
