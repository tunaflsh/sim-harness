import * as fs from "node:fs";

import { type SimConfig } from "../config/constants.js";
import { loadConfig } from "../config/schema.js";
import { SimError, SyncError } from "../core/errors.js";
import { codeFenceRanges, newlineOf, replaceFencedSpans, searchOutside } from "../core/fenced.js";
import { atomicWrite, readOptional, safeRelpath } from "../core/fs.js";
import { escapeRegex, normalizeSlashes } from "../core/utils.js";
import { renderStaticPointer } from "../ledger/render.js";

export const START = "<!-- SIM:START -->";
export const END = "<!-- SIM:END -->";

const START_PATTERN = `^[ \\t]*${escapeRegex(START)}[ \\t]*\\r?$`;
const END_PATTERN = `^[ \\t]*${escapeRegex(END)}[ \\t]*\\r?$`;

export function renderBlock(body: string, newline = "\n"): string {
  const normalized = body.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  const lines = [START, ...normalized.split("\n"), END];
  return lines.join(newline);
}

function findSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const fences = codeFenceRanges(text);
  let pos = 0;
  while (true) {
    const m = searchOutside(START_PATTERN, text, pos, fences);
    if (!m) return spans;
    const e = searchOutside(END_PATTERN, text, m.end, fences);
    if (!e) {
      throw new SyncError(`found ${START} without a matching ${END}; fix the file manually`);
    }
    let end = e.end;
    if (end > 0 && text[end - 1] === "\r") {
      end -= 1;
    }
    spans.push([m.start, end]);
    pos = end;
  }
}

export function extractBlock(text: string): string | null {
  const spans = findSpans(text);
  if (spans.length === 0) return null;
  const [s, e] = spans[0];
  const inner = text.slice(s, e);
  const nl = newlineOf(inner);
  const lines = inner.split(nl);
  return lines.slice(1, -1).join(nl);
}

export function applyFenced(text: string, body: string): string {
  const nl = text ? newlineOf(text) : "\n";
  const block = renderBlock(body, nl);
  const spans = findSpans(text);
  if (spans.length === 0) {
    if (!text.trim()) {
      return block + nl;
    }
    return text.replace(/[\r\n]+$/, "") + nl + nl + block + nl;
  }
  return replaceFencedSpans(text, spans, block);
}

export function syncTarget(root: string, targetPath: string, body: string): "created" | "updated" | "unchanged" {
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    throw new SimError("sync target must be a non-empty relative file path");
  }
  const relPosix = normalizeSlashes(targetPath.trim());
  if (relPosix === "." || relPosix.endsWith("/") || relPosix.endsWith("/.")) {
    throw new SimError(`sync target ${JSON.stringify(targetPath)} must be a relative file path inside the project`);
  }
  const fullPath = safeRelpath(root, targetPath, "sync target");
  try {
    if (fs.statSync(fullPath).isDirectory()) {
      throw new SyncError(`${targetPath} is a directory, not a file`);
    }
  } catch (err) {
    if (err instanceof SyncError) throw err;
  }

  const current = readOptional(fullPath);
  const nextText = applyFenced(current ?? "", body);

  if (current === nextText) {
    return "unchanged";
  }
  atomicWrite(fullPath, nextText);
  return current === null ? "created" : "updated";
}

export function syncAll(root: string, cfg?: SimConfig): Array<[string, string]> {
  const config = cfg ?? loadConfig(root);
  const body = renderStaticPointer(config);
  const results: Array<[string, string]> = [];
  const errors: string[] = [];
  for (const targetPath of config.sync_targets) {
    try {
      results.push([targetPath, syncTarget(root, targetPath, body)]);
    } catch (err) {
      const msg = (err as Error).message;
      results.push([targetPath, `error: ${msg}`]);
      errors.push(`${targetPath}: ${msg}`);
    }
  }
  if (errors.length > 0) {
    throw new SyncError("sync failed for " + errors.join("; "), results);
  }
  return results;
}
