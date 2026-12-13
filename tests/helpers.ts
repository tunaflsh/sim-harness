import * as assert from "node:assert/strict";
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Works whether executed from tests/ or .test-dist/tests/
export const REPO = path.basename(path.dirname(HERE)) === ".test-dist"
  ? path.resolve(HERE, "..", "..")
  : path.resolve(HERE, "..");
export const CLI_DIST = path.join(REPO, "dist", "cli.js");
export const MCP_DIST = path.join(REPO, "dist", "mcp.js");
export const TOY_FIXTURE = path.join(REPO, "tests", "fixtures", "toy_project");

export function makeTempDir(prefix = "sim-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function rmDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

export function gitAvailable(): boolean {
  const res = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !res.error && res.status === 0;
}

export function initGitRepo(dir: string): void {
  const r = spawnSync("git", ["init", "-q", dir], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  spawnSync("git", ["config", "user.name", "Sim Test"], { cwd: dir, encoding: "utf8" });
  spawnSync("git", ["config", "user.email", "sim-test@example.com"], { cwd: dir, encoding: "utf8" });
  spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir, encoding: "utf8" });
  spawnSync("git", ["config", "tag.gpgsign", "false"], { cwd: dir, encoding: "utf8" });
  // Isolate tests from any host-global core.hooksPath in ~/.gitconfig.
  spawnSync("git", ["config", "core.hooksPath", ".git/hooks"], { cwd: dir, encoding: "utf8" });
}

export function copyToyProject(dest: string, withGit = true): string {
  fs.cpSync(TOY_FIXTURE, dest, { recursive: true });
  if (withGit && gitAvailable()) {
    initGitRepo(dest);
  }
  return dest;
}

export function runCliSync(
  project: string | null,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string } = {},
): SpawnSyncReturns<string> {
  const fullArgs = project ? ["-C", project, ...args] : [...args];
  return spawnSync(process.execPath, [CLI_DIST, ...fullArgs], {
    cwd: options.cwd ?? project ?? REPO,
    env: options.env ? { ...process.env, ...options.env } : process.env,
    encoding: "utf8",
    input: options.input,
    timeout: 30_000,
  });
}

export function runCliAsync(
  project: string,
  args: string[],
): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const fullArgs = ["-C", project, ...args];
    const child = spawn(process.execPath, [CLI_DIST, ...fullArgs], {
      cwd: project,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`runCliAsync timed out after 30000ms: ${args.join(" ")}`));
    }, 30_000);
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ status: code ?? 1, stdout, stderr });
    });
  });
}

export function assertOk(res: SpawnSyncReturns<string>): SpawnSyncReturns<string> {
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  return res;
}

export function makeTool(
  project: string,
  name: string,
  content = "#!/bin/sh\necho ok\n",
  options: { executable?: boolean; toolsDir?: string } = {},
): string {
  const dir = path.join(project, options.toolsDir ?? "tools");
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, content, "utf8");
  fs.chmodSync(filePath, (options.executable ?? true) ? 0o755 : 0o644);
  return filePath;
}

export function makeSkill(
  project: string,
  name: string,
  description = "A test tool",
  options: { skillsDir?: string; frontmatter?: string } = {},
): string {
  const dir = path.join(project, options.skillsDir ?? ".agents/skills", name);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, "SKILL.md");
  const text =
    options.frontmatter ?? `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;
  fs.writeFileSync(filePath, text, "utf8");
  return filePath;
}

export function ts(n: number): string {
  const hh = String(10 + Math.floor(n / 60)).padStart(2, "0");
  const mm = String(n % 60).padStart(2, "0");
  return `2026-11-28T${hh}:${mm}:00Z`;
}
