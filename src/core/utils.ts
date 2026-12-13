import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isStrictInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

export function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function oneLine(text: unknown): string {
  return String(text ?? "")
    .trim()
    .replace(/\s+/g, " ");
}

export function brief(text: unknown, limit = 240): string {
  let s = oneLine(text).replace(/<!--/g, "&lt;!--").replace(/-->/g, "--&gt;");
  if (s.length > limit) {
    s = s.slice(0, limit - 1).trimEnd() + "…";
  }
  return s;
}

export function cleanList(values?: Iterable<string> | null): string[] {
  const out: string[] = [];
  if (!values) return out;
  for (const v of values) {
    for (const part of String(v).split(",")) {
      const trimmed = part.trim();
      if (trimmed && !out.includes(trimmed)) {
        out.push(trimmed);
      }
    }
  }
  return out;
}

export function cleanPaths(values?: Iterable<string> | null): string[] {
  const out: string[] = [];
  if (!values) return out;
  for (const v of values) {
    const trimmed = String(v).trim();
    if (trimmed && !out.includes(trimmed)) {
      out.push(trimmed);
    }
  }
  return out;
}

export function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, "/");
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function envPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  const floored = Math.floor(n);
  return Number.isFinite(n) && floored >= 1 ? floored : fallback;
}

export function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isDirectMain(entryMetaUrl: string): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(entryMetaUrl));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(entryMetaUrl));
  }
}
