import { type SimConfig } from "./config.js";
export declare const LEGACY_V1_VERSION = "1.0.0";
export declare const SEMVER_RE: RegExp;
export declare function parseSemver(version: string): [number, number, number] | null;
export declare function compareSemver(a: string, b: string): number;
export declare function repoHarnessVersion(cfg: Pick<SimConfig, "harness_version">): string;
export declare function resolveChangelogPath(): string | null;
export declare function extractChangelogSections(changelogText: string, fromVersion: string, toVersion: string): string;
export declare function readMigrationNotes(fromVersion: string, toVersion?: string): string;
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
export declare function assertHarnessVersionCurrent(simRoot: string, cfg?: SimConfig, options?: AssertHarnessVersionOptions): void;
