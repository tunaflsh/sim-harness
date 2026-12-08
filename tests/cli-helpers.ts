import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { END, extractBlock, START } from "../src/sync/fenced-sync.js";
import { assertOk, runCliSync, TOY_FIXTURE } from "./helpers.js";

export const FIXTURE_PROSE = fs.readFileSync(path.join(TOY_FIXTURE, "AGENTS.md"), "utf8");

export function blockOf(project: string): string {
  const text = fs.readFileSync(path.join(project, "AGENTS.md"), "utf8");
  const inner = extractBlock(text);
  assert.ok(inner !== null, text);
  return inner;
}

export function summaryOf(project: string, extraArgs: string[] = []): string {
  return assertOk(runCliSync(project, ["summary", ...extraArgs])).stdout;
}

export function proseOutsideBlock(project: string): string {
  const text = fs.readFileSync(path.join(project, "AGENTS.md"), "utf8");
  const start = text.indexOf(START);
  const end = text.indexOf(END) + END.length;
  return text.slice(0, start) + text.slice(end);
}

export function queueArgs(
  opts: {
    name?: string;
    pid?: string;
    verdict?: string;
    i?: number;
    what?: string;
    predicted?: string;
    observed?: string;
    more?: string[];
  } = {},
): string[] {
  const i = opts.i ?? 0;
  const args = ["queue"];
  if (opts.pid) {
    args.push("--id", opts.pid);
  } else {
    args.push("--name", opts.name ?? `Problem ${i}`);
  }
  args.push(
    "--what",
    opts.what ?? `Approach ${i}`,
    "--observed",
    opts.observed ?? `Observed ${i}`,
    "--verdict",
    opts.verdict ?? "falsified",
  );
  if (opts.predicted !== undefined) {
    args.push("--predicted", opts.predicted);
  }
  if (opts.more) args.push(...opts.more);
  return args;
}

export function recordAttempt(
  project: string | null,
  opts: {
    name?: string;
    pid?: string;
    verdict?: string;
    i?: number;
    what?: string;
    predicted?: string;
    observed?: string;
    more?: string[];
    reopen?: boolean;
  } = {},
  runOpts: { cwd?: string; env?: Record<string, string | undefined> } = {},
) {
  const queued = assertOk(runCliSync(project, queueArgs(opts), runOpts));
  const match = queued.stdout.match(/Queued (Q\d+)/);
  assert.ok(match, `expected Queued Q# in output, got: ${queued.stdout}`);
  const promoteArgs = ["promote", match[1]];
  if (opts.reopen) promoteArgs.push("--reopen");
  return assertOk(runCliSync(project, promoteArgs, runOpts));
}
