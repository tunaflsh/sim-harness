import * as path from "node:path";

import { CONFIG_FILE, SIM_DIR } from "../config/constants.js";
import { resolveSimRoots, type SimRoots } from "../config/roots.js";
import { SimError } from "../core/errors.js";
import { isStrictInt } from "../core/utils.js";
import type { McpToolDefinition } from "./schemas.js";

export function optString(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") {
    throw new SimError(`'${key}' must be a string`);
  }
  return v;
}

export function optNonEmptyString(obj: Record<string, unknown>, key: string): string | undefined {
  const v = optString(obj, key);
  return v && v.trim() ? v : undefined;
}

export function reqString(obj: Record<string, unknown>, key: string): string {
  const v = optString(obj, key);
  if (v === undefined || !v.trim()) {
    throw new SimError(`'${key}' is required and must be a non-empty string`);
  }
  return v;
}

export function optBool(obj: Record<string, unknown>, key: string): boolean | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") {
    throw new SimError(`'${key}' must be a boolean`);
  }
  return v;
}

export function optInt(obj: Record<string, unknown>, key: string): number | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (!isStrictInt(v)) {
    throw new SimError(`'${key}' must be an integer`);
  }
  return v;
}

export function optStringArray(
  obj: Record<string, unknown>,
  key: string,
  errorMessage = `'${key}' must be a list of strings`,
): string[] | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") {
    return v
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (!Array.isArray(v) || !v.every((item) => typeof item === "string")) {
    throw new SimError(errorMessage);
  }
  return [...v];
}

export function rejectUnknownKeys(toolDef: McpToolDefinition, rawArgs: Record<string, unknown>): void {
  const allowed = toolDef.inputSchema.properties;
  const unknown: string[] = [];
  for (const key of Object.keys(rawArgs)) {
    if (!(key in allowed)) {
      unknown.push(key);
    }
  }
  if (unknown.length > 0) {
    throw new SimError(`unknown argument(s) for tool '${toolDef.name}': ${unknown.sort().join(", ")}`);
  }
}

export function resolveStartCwd(args: Record<string, unknown>, defaultCwd?: string): string {
  const raw = optString(args, "cwd");
  if (raw !== undefined && raw.trim()) {
    return path.resolve(raw);
  }
  if (defaultCwd !== undefined && defaultCwd.trim()) {
    return path.resolve(defaultCwd);
  }
  throw new SimError("'cwd' is required (pass the workspace/project directory)");
}

export function requireProjectRoots(cwd: string): SimRoots {
  const roots = resolveSimRoots(cwd);
  if (roots === null) {
    throw new SimError(`no ${SIM_DIR}/${CONFIG_FILE} found in ${cwd} or any parent; run 'init' first`);
  }
  return roots;
}

export function requireProjectRoot(cwd: string): string {
  return requireProjectRoots(cwd).simRoot;
}
