import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { apply, type DshToolDefinition } from "../src/dsh.js";
import {
  buildUsageEvent,
  computeUsageStats,
  executeSimTool,
  readUsageEvents,
  recordUsageEvent,
  renderUsageStats,
  resetUsageLog,
  SIM_TOOL_NAMES,
  TRANSIENT_EXCLUDE_LINES,
  usagePath,
  type UsageStatsReport,
} from "../src/index.js";
import {
  assertOk,
  copyToyProject,
  gitAvailable,
  makeTempDir,
  rmDir,
  runCliAsync,
  runCliSync,
} from "./helpers.js";

function git(cwd: string, args: string[]) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  return res;
}

function commitAll(dir: string, msg: string): void {
  assert.equal(git(dir, ["add", "-A"]).status, 0);
  const res = git(dir, ["commit", "--no-gpg-sign", "-m", msg]);
  assert.equal(res.status, 0, res.stderr || res.stdout);
}

function createDshTools(defaultDir: string): Map<string, DshToolDefinition> {
  const map = new Map<string, DshToolDefinition>();
  apply({
    get: (k) => (k === "workingDirectory" ? { defaultDirectory: defaultDir } : undefined),
    tools: { register: (t) => map.set(t.name, t) },
  });
  return map;
}

test("cross-channel instrumentation (MCP, DSH, CLI), linked worktree aggregation, and self-clean sim stats", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const base = makeTempDir("sim-usage-xchan-");
  const repoDir = path.join(base, "repo");
  const wtDir = path.join(base, "wt1");
  t.after(() => {
    git(repoDir, ["worktree", "remove", "--force", wtDir]);
    rmDir(base);
  });

  copyToyProject(repoDir, true);
  commitAll(repoDir, "initial");

  assertOk(runCliSync(repoDir, ["init", "--vcs-mode", "tracked"]));
  commitAll(repoDir, "init sim");

  // Seed P1, P2, P3
  for (const [name, tags, what, obs] of [
    ["Cache TTL boundary", "cache,ttl", "Changed <= to <", "Boundary test passes"],
    ["Unused metrics spike", "metrics", "Capped labels", "Bounded"],
    ["Auth token race", "auth", "Deduplicated refresh", "Zero dupes"],
  ]) {
    assertOk(
      runCliSync(repoDir, [
        "record",
        "--name",
        name,
        "--tags",
        tags,
        "--what",
        what,
        "--observed",
        obs,
        "--verdict",
        "fixed",
        "--backfill",
        "--promote",
      ]),
    );
  }

  // Reset before exact cross-channel measurement
  const resetRes = assertOk(runCliSync(repoDir, ["stats", "--reset"]));
  assert.match(resetRes.stdout, /Reset usage log/);
  assert.equal(fs.existsSync(usagePath(repoDir)), false);

  // Help flags must NOT record usage
  assertOk(runCliSync(repoDir, ["summary", "--help"]));
  assertOk(runCliSync(repoDir, ["stats", "--help"]));
  assert.equal(fs.existsSync(usagePath(repoDir)), false);

  // MCP calls (5: 4 ok, 1 error)
  assert.equal((await executeSimTool("summary", { cwd: repoDir })).isError, undefined);
  assert.equal((await executeSimTool("find", { cwd: repoDir, id: "P1" })).isError, undefined);
  assert.equal((await executeSimTool("find", { cwd: repoDir, query: "cache" })).isError, undefined);
  assert.equal((await executeSimTool("find", { cwd: repoDir, query: "no_such_term_abc" })).isError, undefined);
  assert.equal((await executeSimTool("find", { cwd: repoDir, id: "P999" })).isError, true);

  // DSH calls (4 ok)
  const dshTools = createDshTools(repoDir);
  await dshTools.get("sim_summary")!.execute({});
  await dshTools.get("sim_find")!.execute({ id: "P1" });
  await dshTools.get("sim_find")!.execute({ id: "P3" });
  await dshTools.get("sim_check_tools")!.execute({});

  // CLI calls from linked Git worktree (3 calls: 2 ok + 1 zero-match search which exits 1 but ok=true)
  assert.equal(git(repoDir, ["worktree", "add", "-b", "wt-usage", wtDir]).status, 0);
  assertOk(runCliSync(null, ["summary"], { cwd: wtDir }));
  assertOk(runCliSync(null, ["find", "--id", "P3"], { cwd: wtDir }));
  const noMatchCli = runCliSync(null, ["find", "no_such_term_abc"], { cwd: wtDir });
  assert.equal(noMatchCli.status, 1);

  // Linked worktree has NO separate .sim/usage.jsonl; all events aggregated in primary
  assert.equal(fs.existsSync(usagePath(wtDir)), false);
  assert.equal(fs.existsSync(usagePath(repoDir)), true);

  // sim stats works from both primary and linked worktree and never pollutes its own counts
  const statsJson1 = assertOk(runCliSync(repoDir, ["stats", "--json"]));
  const statsJson2 = assertOk(runCliSync(null, ["stats", "--json"], { cwd: wtDir }));
  const statsText = assertOk(runCliSync(repoDir, ["stats"]));

  const r1 = JSON.parse(statsJson1.stdout) as UsageStatsReport;
  const r2 = JSON.parse(statsJson2.stdout) as UsageStatsReport;
  assert.equal(r1.total_calls, 12);
  assert.equal(r2.total_calls, 12);
  assert.deepEqual(r1.by_channel, { mcp: 5, dsh: 4, cli: 3 });
  assert.equal(r1.errors, 1);
  assert.equal(r1.linked_worktree_calls, 3);
  assert.equal(r1.by_tool.find.calls, 8);
  assert.equal(r1.by_tool.find.errors, 1);
  assert.equal(r1.by_tool.summary.calls, 3);
  assert.equal(r1.by_tool.check_tools.calls, 1);

  // Search health tracks repeated zero-match query
  assert.equal(r1.search_health.searches, 3);
  assert.equal(r1.search_health.zero_match_count, 2);
  assert.deepEqual(r1.search_health.top_zero_match_queries[0], { query: "no_such_term_abc", count: 2 });

  // Per-problem relevance distinguishes P1/P3 from stale P2
  const byId = new Map(r1.problems.map((p) => [p.id, p]));
  assert.equal(byId.get("P1")?.id_lookups, 2);
  assert.equal(byId.get("P1")?.search_hits, 1);
  assert.equal(byId.get("P1")?.summary_impressions, 3);
  assert.equal(byId.get("P1")?.stale, false);
  assert.ok(byId.get("P1")?.last_seen);

  assert.equal(byId.get("P3")?.id_lookups, 2);
  assert.equal(byId.get("P3")?.search_hits, 0);
  assert.equal(byId.get("P3")?.summary_impressions, 3);
  assert.equal(byId.get("P3")?.stale, false);

  assert.equal(byId.get("P2")?.id_lookups, 0);
  assert.equal(byId.get("P2")?.search_hits, 0);
  assert.equal(byId.get("P2")?.updates, 0);
  assert.equal(byId.get("P2")?.summary_impressions, 3);
  assert.equal(byId.get("P2")?.last_seen, null);
  assert.equal(byId.get("P2")?.never_accessed, true);
  assert.equal(byId.get("P2")?.stale, true);
  assert.deepEqual(r1.never_accessed, ["P2"]);
  assert.deepEqual(r1.stale_problems, ["P2"]);

  // Human-readable output renders key sections cleanly
  assert.ok(statsText.stdout.includes("## SIM Usage & Relevance Stats"));
  assert.ok(statsText.stdout.includes("Channels: mcp=5, dsh=4, cli=3 | linked worktrees: 3"));
  assert.ok(statsText.stdout.includes("### Never-Accessed Active Problems (1)"));
  assert.ok(statsText.stdout.includes("P2: Unused metrics spike"));

  // Tracked git working tree stays 100% clean
  assert.equal(git(repoDir, ["status", "--porcelain"]).stdout.trim(), "");
  // 9-tool MCP/DSH surface (stats stays CLI-only)
  assert.equal(SIM_TOOL_NAMES.length, 9);
  assert.equal((SIM_TOOL_NAMES as readonly string[]).includes("stats"), false);
});

test("tracked VCS excludes .sim/usage.jsonl on fresh init and auto-repairs pre-existing repos (including monorepo subdirs)", async (t) => {
  if (!gitAvailable()) {
    t.skip("git not installed");
    return;
  }
  const dir = makeTempDir("sim-usage-vcs-");
  t.after(() => rmDir(dir));

  assert.ok((TRANSIENT_EXCLUDE_LINES as readonly string[]).includes(".sim/usage.jsonl"));

  // 1. Root tracked repo
  copyToyProject(dir, true);
  commitAll(dir, "initial");
  assertOk(runCliSync(dir, ["init", "--vcs-mode", "tracked"]));
  commitAll(dir, "init sim");

  const excludePath = path.join(dir, ".git", "info", "exclude");
  assert.ok(fs.readFileSync(excludePath, "utf8").includes(".sim/usage.jsonl"));
  assert.equal(git(dir, ["status", "--porcelain"]).stdout.trim(), "");

  // Simulate pre-existing tracked repo upgraded without re-running `sim init`
  const stripped = fs
    .readFileSync(excludePath, "utf8")
    .split(/\r?\n/)
    .filter((l) => !l.includes("usage.jsonl"))
    .join("\n");
  fs.writeFileSync(excludePath, stripped + "\n", "utf8");
  fs.rmSync(usagePath(dir), { force: true });

  const sumRes = await executeSimTool("summary", { cwd: dir });
  assert.equal(sumRes.isError, undefined);
  assert.equal(fs.existsSync(usagePath(dir)), true);
  assert.ok(fs.readFileSync(excludePath, "utf8").includes(".sim/usage.jsonl"));
  assert.equal(git(dir, ["status", "--porcelain"]).stdout.trim(), "");

  // 2. Monorepo subdirectory upgrade
  const sub = path.join(dir, "packages", "web");
  fs.mkdirSync(sub, { recursive: true });
  assertOk(runCliSync(sub, ["init", "--vcs-mode", "tracked"]));
  commitAll(dir, "init web sim");
  assert.ok(fs.readFileSync(excludePath, "utf8").includes("packages/web/.sim/usage.jsonl"));

  const strippedSub = fs
    .readFileSync(excludePath, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "packages/web/.sim/usage.jsonl")
    .join("\n");
  fs.writeFileSync(excludePath, strippedSub + "\n", "utf8");
  fs.rmSync(usagePath(sub), { force: true });

  const subSum = await executeSimTool("summary", { cwd: sub });
  assert.equal(subSum.isError, undefined);
  assert.ok(fs.readFileSync(excludePath, "utf8").includes("packages/web/.sim/usage.jsonl"));
  assert.equal(git(dir, ["status", "--porcelain"]).stdout.trim(), "");
});

test("summary health (expanded vs index overflow vs empty), lifecycle updates, and --include-archived", async (t) => {
  const dir = makeTempDir("sim-usage-health-");
  t.after(() => rmDir(dir));
  copyToyProject(dir, false);

  assert.equal((await executeSimTool("init", { cwd: dir })).isError, undefined);

  // Empty summary pull
  assert.equal((await executeSimTool("summary", { cwd: dir })).isError, undefined);

  // Stage + promote P1 and 1-step record P2
  const q1 = await executeSimTool("record", {
    cwd: dir,
    name: "First issue",
    what: "Applied fix one",
    observed: "Tests pass",
    verdict: "fixed",
  });
  assert.equal(q1.isError, undefined);
  assert.equal((await executeSimTool("record", { cwd: dir, id: "Q1", promote: true })).isError, undefined);

  const r2 = await executeSimTool("record", {
    cwd: dir,
    name: "Second issue",
    what: "Applied fix two",
    observed: "Tests pass",
    verdict: "fixed",
    promote: true,
  });
  assert.equal(r2.isError, undefined);

  // Legacy queue/promote lines in usage.jsonl remain parseable and backward-compatible
  fs.appendFileSync(
    usagePath(dir),
    JSON.stringify({ ts: "2026-12-10T00:00:00Z", tool: "queue", channel: "mcp", ok: true, duration_ms: 4 }) +
      "\n" +
      JSON.stringify({ ts: "2026-12-10T00:01:00Z", tool: "promote", channel: "mcp", ok: true, duration_ms: 5 }) +
      "\n",
    "utf8",
  );

  // Expanded summary pull (default 16000 budget)
  assert.equal((await executeSimTool("summary", { cwd: dir })).isError, undefined);

  // Force index overflow via tiny budget
  assert.equal((await executeSimTool("init", { cwd: dir, summary_budget_chars: 10 })).isError, undefined);
  assert.equal((await executeSimTool("summary", { cwd: dir })).isError, undefined);
  assert.equal((await executeSimTool("init", { cwd: dir, summary_budget_chars: 16000 })).isError, undefined);

  // Archive P2
  assert.equal((await executeSimTool("archive", { cwd: dir, id: "P2" })).isError, undefined);

  // Default stats excludes archived P2 from problems list
  const activeStats = computeUsageStats(dir);
  assert.equal(activeStats.summary_health.pulls, 3);
  assert.equal(activeStats.summary_health.empty_count, 1);
  assert.equal(activeStats.summary_health.expanded_count, 1);
  assert.equal(activeStats.summary_health.index_overflow_count, 1);
  assert.ok(activeStats.summary_health.overflow_rate > 0.3 && activeStats.summary_health.overflow_rate < 0.34);
  assert.equal(activeStats.active_problems_count, 1);
  assert.equal(activeStats.archived_problems_count, 1);
  assert.deepEqual(
    activeStats.problems.map((p) => p.id),
    ["P1"],
  );
  assert.equal(activeStats.malformed_lines, 0);
  assert.equal(activeStats.by_tool.record.calls, 3);
  assert.equal(activeStats.by_tool.queue.calls, 1);
  assert.equal(activeStats.by_tool.promote.calls, 1);
  assert.equal(activeStats.problems[0].updates, 1); // promoted P1
  assert.equal(activeStats.problems[0].summary_impressions, 2); // expanded + index pulls

  // --include-archived includes P2 with archived=true, stale=false
  const withArchRes = assertOk(runCliSync(dir, ["stats", "--include-archived", "--json"]));
  const withArch = JSON.parse(withArchRes.stdout) as UsageStatsReport;
  const p2 = withArch.problems.find((p) => p.id === "P2");
  assert.ok(p2);
  assert.equal(p2.archived, true);
  assert.equal(p2.updates, 2); // promoted + archived
  assert.equal(p2.stale, false);
});

test("concurrency safety across parallel in-process calls and parallel CLI subprocesses", async (t) => {
  const dir = makeTempDir("sim-usage-conc-");
  t.after(() => rmDir(dir));
  copyToyProject(dir, false);
  assertOk(runCliSync(dir, ["init"]));
  resetUsageLog(dir);

  // 16 concurrent in-process MCP + DSH calls
  const dshTools = createDshTools(dir);
  const inProc: Array<Promise<unknown>> = [];
  for (let i = 0; i < 8; i += 1) {
    inProc.push(executeSimTool("summary", { cwd: dir }));
    inProc.push(dshTools.get("sim_summary")!.execute({}));
  }
  await Promise.all(inProc);

  // 6 concurrent CLI subprocesses
  const subProcs = Array.from({ length: 6 }, () => runCliAsync(dir, ["summary"]));
  const subResults = await Promise.all(subProcs);
  for (const r of subResults) {
    assert.equal(r.status, 0, r.stderr);
  }

  const parsed = readUsageEvents(dir);
  assert.equal(parsed.malformedLines, 0);
  assert.equal(parsed.events.length, 22);
  const stats = computeUsageStats(dir);
  assert.deepEqual(stats.by_channel, { mcp: 8, dsh: 8, cli: 6 });
});

test("resilience: corruption tolerance, read-only .sim/ non-fatal, and uninitialized directory untouched", async (t) => {
  const dir = makeTempDir("sim-usage-resil-");
  const uninitDir = makeTempDir("sim-usage-uninit-");
  t.after(() => {
    try {
      fs.chmodSync(path.join(dir, ".sim"), 0o755);
      if (fs.existsSync(usagePath(dir))) fs.chmodSync(usagePath(dir), 0o644);
    } catch {
      // ignore
    }
    rmDir(dir);
    rmDir(uninitDir);
  });

  // Uninitialized directory must never create .sim/ or usage.jsonl on error
  const uninitRes = await executeSimTool("summary", { cwd: uninitDir });
  assert.equal(uninitRes.isError, true);
  assert.equal(fs.existsSync(path.join(uninitDir, ".sim")), false);

  copyToyProject(dir, false);
  assertOk(runCliSync(dir, ["init"]));
  resetUsageLog(dir);
  assert.equal((await executeSimTool("summary", { cwd: dir })).isError, undefined);

  // Inject malformed JSON and schema-invalid JSON lines
  fs.appendFileSync(usagePath(dir), "{not valid json\n{\"ts\":123,\"tool\":\"bad\"}\n", "utf8");
  assert.equal((await executeSimTool("summary", { cwd: dir })).isError, undefined);

  const stats = computeUsageStats(dir);
  assert.equal(stats.total_calls, 2);
  assert.equal(stats.malformed_lines, 2);
  assert.ok(renderUsageStats(stats).includes("skipped 2 malformed line(s)"));

  // Read-only .sim/ and usage.jsonl must NEVER break MCP, DSH, or CLI tool calls
  fs.chmodSync(usagePath(dir), 0o444);
  fs.chmodSync(path.join(dir, ".sim"), 0o555);

  const roMcp = await executeSimTool("summary", { cwd: dir });
  assert.equal(roMcp.isError, undefined);
  const dshTools = createDshTools(dir);
  const roDsh = await dshTools.get("sim_summary")!.execute({});
  assert.ok(roDsh.includes("SIM Memory Briefing"));
  const roCli = runCliSync(dir, ["summary"]);
  assert.equal(roCli.status, 0);
});

test("size-capped rotation trims oldest lines cleanly without splitting JSON or UTF-8", (t) => {
  const dir = makeTempDir("sim-usage-rot-");
  t.after(() => rmDir(dir));
  copyToyProject(dir, false);
  assertOk(runCliSync(dir, ["init"]));
  resetUsageLog(dir);

  const maxBytes = 2048;
  const keepBytes = 1024;
  for (let i = 0; i < 40; i += 1) {
    const ev = buildUsageEvent({
      tool: "find",
      channel: "mcp",
      ok: true,
      durationMs: i,
      meta: { find_mode: "search", query: `query_测试_${i}`, match_count: 0 },
    });
    recordUsageEvent(dir, ev, { maxBytes, keepBytes });
  }

  const finalSize = fs.statSync(usagePath(dir)).size;
  assert.ok(finalSize <= maxBytes, `expected rotated file <= ${maxBytes} bytes, got ${finalSize}`);
  const { events, malformedLines } = readUsageEvents(dir);
  assert.equal(malformedLines, 0, "rotation must never produce malformed JSON lines");
  assert.ok(events.length > 0 && events.length < 40);
  // Most recent event is preserved
  assert.equal(events[events.length - 1].query, "query_测试_39");
});

test("window filtering (--days N) and --reset flag validation", async (t) => {
  const dir = makeTempDir("sim-usage-win-");
  t.after(() => rmDir(dir));
  copyToyProject(dir, false);
  assertOk(runCliSync(dir, ["init"]));
  resetUsageLog(dir);

  const now = Date.now();
  const oldTs = new Date(now - 15 * 24 * 60 * 60 * 1000).toISOString();
  const recentTs = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();

  recordUsageEvent(dir, buildUsageEvent({ tool: "summary", channel: "mcp", ok: true, durationMs: 5, ts: oldTs }));
  recordUsageEvent(dir, buildUsageEvent({ tool: "find", channel: "cli", ok: true, durationMs: 7, ts: recentTs }));

  const allStats = JSON.parse(assertOk(runCliSync(dir, ["stats", "--json"])).stdout) as UsageStatsReport;
  assert.equal(allStats.total_calls, 2);
  assert.equal(allStats.window_days, null);

  const weekStats = JSON.parse(assertOk(runCliSync(dir, ["stats", "--days", "7", "--json"])).stdout) as UsageStatsReport;
  assert.equal(weekStats.total_calls, 1);
  assert.equal(weekStats.window_days, 7);
  assert.equal(weekStats.by_channel.cli, 1);
  assert.equal(weekStats.by_channel.mcp, 0);

  // Invalid flag combos fail cleanly with exit 2
  assert.equal(runCliSync(dir, ["stats", "--days", "0"]).status, 2);
  assert.equal(runCliSync(dir, ["stats", "--reset", "--days", "7"]).status, 2);

  // --reset --json removes file and returns exit 0
  const resetJson = JSON.parse(assertOk(runCliSync(dir, ["stats", "--reset", "--json"])).stdout) as {
    reset: boolean;
    removed: boolean;
  };
  assert.deepEqual(resetJson, { reset: true, removed: true });
  const afterReset = JSON.parse(assertOk(runCliSync(dir, ["stats", "--json"])).stdout) as UsageStatsReport;
  assert.equal(afterReset.total_calls, 0);

  // Invalid timestamps in usage.jsonl count as malformed, and archived-only ledgers report clearly
  fs.writeFileSync(
    usagePath(dir),
    JSON.stringify({ ts: "not-a-date", tool: "summary", channel: "cli", ok: true, duration_ms: 1 }) + "\n",
    "utf8",
  );
  const badTsRes = JSON.parse(assertOk(runCliSync(dir, ["stats", "--json"])).stdout) as UsageStatsReport;
  assert.equal(badTsRes.malformed_lines, 1);
  assert.equal(badTsRes.total_calls, 0);

  assert.equal(
    Boolean(
      (
        await executeSimTool("record", {
          cwd: dir,
          name: "Archived only problem",
          what: "Test archived stats message",
          observed: "Done",
          verdict: "fixed",
          backfill: true,
          promote: true,
        })
      ).isError,
    ),
    false,
  );
  assert.equal(Boolean((await executeSimTool("archive", { cwd: dir, id: "P1", archived: true })).isError), false);
  const archStatsOut = assertOk(runCliSync(dir, ["stats"])).stdout;
  assert.match(archStatsOut, /No active problems in ledger \(1 archived; pass --include-archived to show\)/);
});
