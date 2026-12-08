import * as path from "node:path";

import { type SimConfig } from "../config/constants.js";
import { fileSize, realpathSafe } from "../core/fs.js";

// Common instruction-file caps across coding-agent harnesses.
export const TRUNCATE_BYTES = 24_000; // per-file cap (24 KB / 24,000 bytes)
export const CONTEXT_TOKEN_LIMIT = 20_000; // aggregate always-on instruction files budget
export const CHARS_PER_TOKEN = 4; // rough estimate for warnings

/**
 * Deduplicated real paths of peer instruction files commonly loaded into agent
 * context every turn (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, plus any configured
 * `cfg.sync_targets`).
 */
function alwaysOnFiles(root: string, cfg: SimConfig): Array<{ label: string; real: string }> {
  const candidates: Array<{ label: string; full: string }> = [
    { label: "AGENTS.md", full: path.join(root, "AGENTS.md") },
    { label: "CLAUDE.md", full: path.join(root, "CLAUDE.md") },
    { label: "GEMINI.md", full: path.join(root, "GEMINI.md") },
    ...cfg.sync_targets.map((targetPath) => ({
      label: targetPath,
      full: path.join(root, path.normalize(targetPath)),
    })),
  ];
  const seen = new Set<string>();
  const unique: Array<{ label: string; real: string }> = [];
  for (const { label, full } of candidates) {
    if (fileSize(full) === null) continue;
    const real = realpathSafe(full);
    if (!seen.has(real)) {
      seen.add(real);
      unique.push({ label, real });
    }
  }
  return unique;
}

/**
 * Warn when instruction files are large enough that coding-agent harnesses may
 * truncate per-file content (> 24 KB / 24,000 bytes) or demote aggregate
 * always-on instruction files (> ~20k tokens) to path pointers.
 */
export function contextWarnings(root: string, cfg: SimConfig): string[] {
  const msgs: string[] = [];
  for (const targetPath of cfg.sync_targets) {
    const size = fileSize(path.join(root, path.normalize(targetPath)));
    if (size !== null && size > TRUNCATE_BYTES) {
      msgs.push(
        `${targetPath} is ${(size / 1000).toFixed(1)} KB (> 24 KB / 24,000 bytes): coding-agent harnesses commonly ` +
          "truncate instruction files beyond 24,000 bytes, so the SIM block may not reach agents. " +
          "Trim the file or move the SIM block near the top.",
      );
    }
  }

  const files = alwaysOnFiles(root, cfg);
  let totalBytes = 0;
  for (const f of files) {
    totalBytes += fileSize(f.real) ?? 0;
  }
  const tokens = Math.floor(totalBytes / CHARS_PER_TOKEN);
  if (tokens > CONTEXT_TOKEN_LIMIT) {
    const names = files.map((f) => f.label).join(", ");
    msgs.push(
      `Instruction files (${names}) total ~${tokens} tokens ` +
        `(> ${CONTEXT_TOKEN_LIMIT}): harnesses commonly truncate or demote oversized always-on instruction files ` +
        "to path pointers. Trim them; agents can still pull the briefing via the `sim` MCP tool or `sim summary`.",
    );
  }
  return msgs;
}
