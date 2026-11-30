import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { defaultConfig, loadConfig, SimError, validateConfig, writeConfig } from "../src/config.js";
import { renderStaticPointer } from "../src/ledger.js";
import * as sync from "../src/sync.js";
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
    sync.applyFenced("# Notes\n\nkeep me\n", body()),
    "# Notes\n\nkeep me\n\n<!-- SIM:START -->\n## Title\n\n- hello\n<!-- SIM:END -->\n",
  );
  assert.equal(sync.applyFenced("", body()), "<!-- SIM:START -->\n## Title\n\n- hello\n<!-- SIM:END -->\n");

  const original = PROSE_BEFORE + sync.renderBlock(body("old")) + "\n" + PROSE_AFTER;
  const once = sync.applyFenced(original, body("new"));
  assert.ok(once.startsWith(PROSE_BEFORE) && once.endsWith("\n" + PROSE_AFTER));
  assert.equal(sync.applyFenced(once, body("new")), once);
  assert.equal(sync.extractBlock(once), "## Title\n\n- new");

  // CRLF preservation
  const crlf = "# Win\r\n\r\n<!-- SIM:START -->\r\nold\r\n<!-- SIM:END -->\r\ntail\r\n";
  assert.equal(sync.applyFenced(crlf, "a\nb"), "# Win\r\n\r\n<!-- SIM:START -->\r\na\r\nb\r\n<!-- SIM:END -->\r\ntail\r\n");

  // Inline mentions & code fences untouched
  const example = "# Doc\n\n```markdown\n<!-- SIM:START -->\nexample\n<!-- SIM:END -->\n```\n\n~~~\n<!-- SIM:START -->\n~~~\n";
  const fencedOut = sync.applyFenced(example, body());
  assert.ok(fencedOut.startsWith(example));
  assert.equal(sync.applyFenced(fencedOut, body()), fencedOut);

  // Unclosed code fence does not hide the real block
  const unclosed = "```\nstray fence\n" + sync.renderBlock("old") + "\n";
  assert.equal(sync.applyFenced(unclosed, "new"), "```\nstray fence\n" + sync.renderBlock("new") + "\n");

  // Duplicates collapse to one
  const blk = sync.renderBlock("old");
  assert.equal(
    sync.applyFenced(`top\n${blk}\nmiddle\n${blk}\nbottom\n`, "new"),
    "top\n<!-- SIM:START -->\nnew\n<!-- SIM:END -->\nmiddle\nbottom\n",
  );

  // Unterminated block throws
  assert.throws(() => sync.applyFenced("x\n<!-- SIM:START -->\nstuff\n", body()), sync.SyncError);
});

// --------------------------------------------------------------------------- targets on disk

test("sync creates, updates, preserves prose byte-for-byte, writes through symlinks, and protects standalone files", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  writeConfig(dir, defaultConfig("demo"));

  assert.deepEqual(sync.syncAll(dir), [["AGENTS.md", "created"]]);
  assert.deepEqual(sync.syncAll(dir), [["AGENTS.md", "unchanged"]]);

  const agents = path.join(dir, "AGENTS.md");
  fs.writeFileSync(agents, PROSE_BEFORE + sync.renderBlock("stale") + "\n" + PROSE_AFTER, "utf8");
  assert.deepEqual(sync.syncAll(dir), [["AGENTS.md", "updated"]]);
  const bytes = fs.readFileSync(agents);
  assert.deepEqual(sync.syncAll(dir), [["AGENTS.md", "unchanged"]]);
  assert.deepEqual(fs.readFileSync(agents), bytes);

  // Standalone target & refusal to clobber unmanaged file
  const cfg = loadConfig(dir);
  cfg.sync_targets = [
    { path: "AGENTS.md", mode: "fenced" },
    { path: ".agents/rules/sim-harness.md", mode: "standalone" },
    { path: "CLAUDE.md", mode: "fenced" },
  ];
  writeConfig(dir, cfg);
  const res = Object.fromEntries(sync.syncAll(dir, cfg));
  assert.deepEqual(res, {
    "AGENTS.md": "unchanged",
    ".agents/rules/sim-harness.md": "created",
    "CLAUDE.md": "created",
  });
  const rulePath = path.join(dir, ".agents/rules/sim-harness.md");
  const ruleText = fs.readFileSync(rulePath, "utf8");
  assert.ok(sync.STANDALONE_NOTE.includes(".sim/config.json"));
  assert.equal(sync.STANDALONE_NOTE.includes(".sim/ledger.json"), false);
  assert.ok(ruleText.startsWith("---\ntrigger: always_on\n---\n" + sync.STANDALONE_NOTE + "\n<!-- SIM:START -->\n"));

  // Standalone CRLF preservation: existing CRLF standalone file stays unchanged without rewriting bytes or mtime
  const crlfRule = ruleText.replace(/\n/g, "\r\n");
  fs.writeFileSync(rulePath, crlfRule, "utf8");
  const oldTime = new Date(Date.now() - 60_000);
  fs.utimesSync(rulePath, oldTime, oldTime);
  const crlfBefore = fs.statSync(rulePath);
  const crlfRes = sync.syncTarget(
    dir,
    { path: ".agents/rules/sim-harness.md", mode: "standalone" },
    renderStaticPointer(cfg),
  );
  assert.equal(crlfRes, "unchanged");
  assert.equal(fs.readFileSync(rulePath, "utf8"), crlfRule);
  assert.equal(fs.statSync(rulePath).mtimeMs, crlfBefore.mtimeMs);

  fs.writeFileSync(path.join(dir, "RULES.md"), "my own rules\n", "utf8");
  assert.throws(() => sync.syncTarget(dir, { path: "RULES.md", mode: "standalone" }, body()), /not managed/);
  assert.equal(fs.readFileSync(path.join(dir, "RULES.md"), "utf8"), "my own rules\n");

  // Symlink write-through: actually updates target through symlink while preserving the symlink itself
  fs.unlinkSync(path.join(dir, "CLAUDE.md"));
  fs.symlinkSync("AGENTS.md", path.join(dir, "CLAUDE.md"));
  fs.writeFileSync(agents, PROSE_BEFORE + sync.renderBlock("stale-via-symlink") + "\n" + PROSE_AFTER, "utf8");
  const symlinkRes = sync.syncAll(dir, {
    ...cfg,
    sync_targets: [
      { path: "CLAUDE.md", mode: "fenced" },
      { path: "AGENTS.md", mode: "fenced" },
    ],
  });
  assert.deepEqual(symlinkRes, [
    ["CLAUDE.md", "updated"],
    ["AGENTS.md", "unchanged"],
  ]);
  assert.equal(fs.lstatSync(path.join(dir, "CLAUDE.md")).isSymbolicLink(), true);
  assert.equal(sync.extractBlock(fs.readFileSync(agents, "utf8"))?.includes("stale-via-symlink"), false);
});

test("broken target does not block other targets and path escapes are rejected", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  const cfg = writeConfig(dir, {
    ...defaultConfig("demo"),
    sync_targets: [
      { path: "CLAUDE.md", mode: "fenced" },
      { path: "AGENTS.md", mode: "fenced" },
    ],
  });
  fs.writeFileSync(path.join(dir, "CLAUDE.md"), "<!-- SIM:START -->\nhalf\n", "utf8");
  assert.throws(
    () => sync.syncAll(dir, cfg),
    (err: unknown) =>
      err instanceof sync.SyncError &&
      err.results?.[1]?.[0] === "AGENTS.md" &&
      err.results?.[1]?.[1] === "created" &&
      err.results?.[0]?.[1]?.startsWith("error:") === true,
  );
  assert.ok(sync.extractBlock(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8")) !== null);

  assert.throws(() => sync.syncTarget(dir, { path: "../escape.md", mode: "fenced" }, body()), SimError);
  for (const bad of ["/etc/passwd", ".", "./", "docs/"]) {
    assert.throws(() => validateConfig({ sync_targets: [{ path: bad }] }), SimError);
  }
});

// --------------------------------------------------------------------------- neutral truncation warnings

test("neutral contextWarnings checks UTF-8 bytes, peer instruction files, symlink dedup, and rule triggers", (t) => {
  const dir = makeTempDir();
  t.after(() => rmDir(dir));
  const cfg = writeConfig(dir, defaultConfig("demo"));

  // Exact 24,000-byte boundary
  const agents = path.join(dir, "AGENTS.md");
  fs.writeFileSync(agents, Buffer.alloc(sync.TRUNCATE_BYTES, "a"));
  assert.deepEqual(sync.contextWarnings(dir, cfg), []);

  // UTF-8 multibyte: 9,000 * 3 bytes = 27,000 bytes > 24,000 bytes
  fs.writeFileSync(agents, "中".repeat(9000), "utf8");
  let msgs = sync.contextWarnings(dir, cfg);
  assert.equal(msgs.length, 1);
  assert.ok(msgs[0].includes("AGENTS.md is 27.0 KB (> 24 KB / 24,000 bytes)"));
  assert.equal(msgs[0].includes("Antigravity"), false); // harness-neutral wording!
  fs.unlinkSync(agents);

  // Symlinks between peer files (AGENTS.md / CLAUDE.md / GEMINI.md) are not double-counted
  const noTargetsCfg = { ...cfg, sync_targets: [] };
  const half = Math.floor((sync.CONTEXT_TOKEN_LIMIT * sync.CHARS_PER_TOKEN) / 2) + 100;
  fs.writeFileSync(agents, "a".repeat(half), "utf8");
  fs.symlinkSync("AGENTS.md", path.join(dir, "CLAUDE.md"));
  fs.symlinkSync("AGENTS.md", path.join(dir, "GEMINI.md"));
  assert.deepEqual(sync.contextWarnings(dir, noTargetsCfg), []);

  // Distinct CLAUDE.md pushes aggregate over 20k tokens
  fs.unlinkSync(path.join(dir, "CLAUDE.md"));
  fs.writeFileSync(path.join(dir, "CLAUDE.md"), "c".repeat(half), "utf8");
  msgs = sync.contextWarnings(dir, noTargetsCfg);
  assert.equal(msgs.length, 1);
  assert.ok(msgs[0].includes("AGENTS.md / CLAUDE.md / GEMINI.md + .agents/rules/*.md"));
  assert.equal(msgs[0].includes("Antigravity"), false);

  // Manual and glob-triggered rules are ignored; nested always_on rules are counted
  fs.unlinkSync(agents);
  fs.unlinkSync(path.join(dir, "CLAUDE.md"));
  fs.unlinkSync(path.join(dir, "GEMINI.md"));
  const rules = path.join(dir, ".agents", "rules");
  fs.mkdirSync(rules, { recursive: true });
  const huge = "x".repeat(sync.CONTEXT_TOKEN_LIMIT * sync.CHARS_PER_TOKEN + 1000);
  fs.writeFileSync(path.join(rules, "manual.md"), `---\ntrigger: manual\n---\n${huge}`);
  fs.writeFileSync(path.join(rules, "scoped.md"), `---\ntrigger: glob\nglobs: '*.py'\n---\n${huge}`);
  assert.deepEqual(sync.contextWarnings(dir, noTargetsCfg), []);

  fs.mkdirSync(path.join(rules, "team"), { recursive: true });
  fs.writeFileSync(path.join(rules, "team", "always.md"), `---\ntrigger: always_on\n---\n${huge}`);
  msgs = sync.contextWarnings(dir, noTargetsCfg);
  assert.equal(msgs.length, 1);
  assert.ok(msgs[0].includes("20000") || msgs[0].includes("20,000"));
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

  const msgs = sync.configureVcs(dir, "local");
  assert.ok(msgs.some((m) => m.includes("added .sim/")));
  assert.deepEqual(sync.configureVcs(dir, "local"), []);
  assert.equal(fs.readFileSync(path.join(dir, ".gitignore"), "utf8"), "build/\n");

  const excludePath = path.join(dir, ".git", "info", "exclude");
  assert.equal(
    fs
      .readFileSync(excludePath, "utf8")
      .split("\n")
      .filter((l) => l === ".sim/").length,
    1,
  );

  const rem = sync.configureVcs(dir, "tracked");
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

  // Install hook -> updated, preserves shebang + existing hook lines
  const r1 = assertOk(runCliSync(dir, ["install-git-hook"]));
  assert.match(r1.stdout, /pre-commit.*\(updated\)/);
  const hookText1 = fs.readFileSync(hookPath, "utf8");
  assert.ok(hookText1.startsWith("#!/bin/sh\n"));
  assert.ok(hookText1.includes(`echo "existing-ok" > "${markerPath}"`));
  assert.ok(hookText1.includes(sync.HOOK_START));
  assert.ok(hookText1.includes("check-tools --staged --strict"));
  assert.ok(hookText1.includes(sync.HOOK_END));

  // Idempotent second run -> unchanged, only one block
  const r2 = assertOk(runCliSync(dir, ["install-git-hook"]));
  assert.match(r2.stdout, /\(unchanged\)/);
  assert.equal(fs.readFileSync(hookPath, "utf8"), hookText1);
  assert.equal(hookText1.split(sync.HOOK_START).length - 1, 1);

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
  assert.match(c2.stdout + c2.stderr, /Undocumented tool\(s\) in tools\/: bad-staged/);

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

  const res = sync.installGitHook(sub);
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

  const res = sync.installGitHook(app);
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
  assert.match(blocked.stdout + blocked.stderr, /Undocumented tool\(s\) in scripts\/my tools\/: helper/);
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
    () => sync.installGitHook(app),
    (err: unknown) => err instanceof SimError && err.message.includes("non-shell interpreter"),
  );
  assert.equal(fs.readFileSync(hookPath, "utf8"), pyHook);

  // 3. Duplicate fenced blocks collapse cleanly to one
  const blk = sync.renderPreCommitBlock({ projectRel: "packages/my app" });
  const dup = `#!/usr/bin/env bash\n\n${blk}\n\necho mid\n\n${blk}\n\necho end\n`;
  const collapsed = sync.applyPreCommitHook(dup, blk);
  assert.equal(collapsed.split(sync.HOOK_START).length - 1, 1);
  assert.ok(collapsed.includes("echo mid") && collapsed.includes("echo end"));
});
