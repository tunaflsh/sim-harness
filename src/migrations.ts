import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { loadConfig, VERSION, type SimConfig } from "./config.js";
import { SimError } from "./core/errors.js";
import { isExistingFile } from "./core/fs.js";

export const LEGACY_V1_VERSION = "1.0.0";
export const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

export function parseSemver(version: string): [number, number, number] | null {
  const m = SEMVER_RE.exec(version.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa) {
    throw new SimError(`invalid semantic version ${JSON.stringify(a)} (expected X.Y.Z)`);
  }
  if (!pb) {
    throw new SimError(`invalid semantic version ${JSON.stringify(b)} (expected X.Y.Z)`);
  }
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) {
      return pa[i] < pb[i] ? -1 : 1;
    }
  }
  return 0;
}

export function repoHarnessVersion(cfg: Pick<SimConfig, "harness_version">): string {
  return cfg.harness_version ?? LEGACY_V1_VERSION;
}

export function resolveChangelogPath(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "..", "CHANGELOG.md"),
    path.resolve(here, "..", "..", "CHANGELOG.md"),
  ];
  for (const candidate of candidates) {
    if (isExistingFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

const CHANGELOG_HEADING_RE = /^## \[(\d+\.\d+\.\d+)\][^\r\n]*$/gm;

export function extractChangelogSections(changelogText: string, fromVersion: string, toVersion: string): string {
  const matches = [...changelogText.matchAll(CHANGELOG_HEADING_RE)];
  if (matches.length === 0) {
    return "";
  }
  const sections: string[] = [];
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    const ver = m[1];
    const start = m.index ?? 0;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? changelogText.length) : changelogText.length;
    if (compareSemver(ver, fromVersion) > 0 && compareSemver(ver, toVersion) <= 0) {
      const chunk = changelogText.slice(start, end).trim();
      if (chunk) {
        sections.push(chunk);
      }
    }
  }
  return sections.join("\n\n");
}

export function readMigrationNotes(fromVersion: string, toVersion: string = VERSION): string {
  const changelogPath = resolveChangelogPath();
  if (changelogPath) {
    try {
      const text = fs.readFileSync(changelogPath, "utf8");
      const sections = extractChangelogSections(text, fromVersion, toVersion);
      if (sections) {
        return sections;
      }
    } catch {
      // Fall back to generic pointer below.
    }
  }
  return `See CHANGELOG.md for changes between v${fromVersion} and v${toVersion}.`;
}

export interface AssertHarnessVersionOptions {
  currentVersion?: string;
  changelogText?: string;
}

/**
 * Enforce that the repository's `.sim/config.json` `harness_version` matches the
 * installed `sim-harness` version. Throws a `SimError` carrying migration guidance
 * and the intervening `CHANGELOG.md` sections on upgrade, or an upgrade prompt when
 * the repo requires a newer `sim-harness` installation.
 */
export function assertHarnessVersionCurrent(
  simRoot: string,
  cfg?: SimConfig,
  options: AssertHarnessVersionOptions = {},
): void {
  const config = cfg ?? loadConfig(simRoot);
  const current = options.currentVersion ?? VERSION;
  const repoVer = repoHarnessVersion(config);
  const cmp = compareSemver(repoVer, current);
  if (cmp === 0) {
    return;
  }
  if (cmp > 0) {
    throw new SimError(
      `This repository (${simRoot}) uses sim-harness v${repoVer}, which is newer than the installed sim-harness v${current}. ` +
        `Upgrade your sim-harness plugin and CLI to v${repoVer} or newer before running SIM tools here.`,
    );
  }
  const notes =
    options.changelogText !== undefined
      ? extractChangelogSections(options.changelogText, repoVer, current)
      : readMigrationNotes(repoVer, current);
  const fromLabel = config.harness_version ? `v${repoVer}` : `v${repoVer} (pre-2.0.0 config)`;
  throw new SimError(
    `sim-harness updated from ${fromLabel} to v${current} — repository migration required for ${simRoot} before running SIM tools.\n` +
      `Solo agents and top-level coordinators: review the release notes below, run \`init\` (\`sim init\`) in the primary worktree to update .sim/config.json and synced instruction files, and apply any repo-specific migration steps.\n` +
      `Subagents and workers: stop and report this upgrade requirement to the coordinator.\n\n` +
      (notes || `See CHANGELOG.md for changes between v${repoVer} and v${current}.`),
  );
}
