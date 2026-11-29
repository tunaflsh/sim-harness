import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export * from "./config.js";
export * from "./ledger.js";
export * from "./sync.js";
export * from "./tool-gate.js";
export { runCli, type CliIO } from "./cli.js";

/**
 * Cordis / DSH plugin metadata and entry point (zero runtime dependencies).
 */
export const name = "sim-harness";

export function packageRoot(): string {
  let cur = path.dirname(fileURLToPath(import.meta.url));
  while (true) {
    if (fs.existsSync(path.join(cur, "package.json"))) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    }
    cur = parent;
  }
}

export function skillsRoot(): string {
  return path.join(packageRoot(), "skills");
}

interface CordisLikeContext {
  skills?: {
    addDir?: (dir: string) => unknown;
    addDirectory?: (dir: string) => unknown;
    register?: (entry: { name: string; path: string }) => unknown;
  };
}

export function apply(ctx: CordisLikeContext | undefined): void {
  const skills = ctx?.skills;
  if (!skills) return;
  const dir = skillsRoot();
  if (typeof skills.addDir === "function") {
    skills.addDir(dir);
  } else if (typeof skills.addDirectory === "function") {
    skills.addDirectory(dir);
  } else if (typeof skills.register === "function") {
    skills.register({ name: "sim", path: path.join(dir, "sim", "SKILL.md") });
  }
}
