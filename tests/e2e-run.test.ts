import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { REPO } from "./helpers.js";

const E2E_RUN_URL = pathToFileURL(path.join(REPO, "tools", "e2e-run.mjs")).href;

async function loadTool() {
  return (await import(E2E_RUN_URL)) as Record<string, (...args: unknown[]) => unknown>;
}

test("e2e-run parses agy JSON (including prefixed noise) and dsh multi-step NDJSON usage", async () => {
  const mod = await loadTool();
  const parseAgyOutput = mod.parseAgyOutput as (s: string) => Record<string, unknown>;
  const parseDshOutput = mod.parseDshOutput as (s: string, elapsed: number | null) => Record<string, unknown>;

  const agyStdout = [
    "some diagnostic line",
    JSON.stringify({
      conversation_id: "conv-1",
      status: "SUCCESS",
      response: "DONE\n",
      duration_seconds: 3.456,
      num_turns: 2,
      usage: {
        input_tokens: 2430,
        cache_read_tokens: 9039,
        output_tokens: 110,
        thinking_tokens: 95,
        total_tokens: 2540,
      },
    }),
  ].join("\n");

  const agy = parseAgyOutput(agyStdout);
  assert.equal(agy.ok, true);
  assert.equal(agy.response, "DONE");
  assert.equal(agy.steps, 2);
  assert.equal(agy.duration_seconds, 3.46);
  assert.deepEqual(agy.usage, {
    uncached_input_tokens: 2430,
    cache_read_tokens: 9039,
    cache_write_tokens: 0,
    prompt_tokens: 11469,
    output_tokens: 110,
    thinking_tokens: 95,
    total_tokens: 11579,
  });

  const dshStdout = [
    JSON.stringify({ type: "session", sessionId: "sess-1", cwd: "/tmp/x" }),
    "[llm-deepseek-api-key] model listing loaded 2 model(s)",
    JSON.stringify({
      type: "status",
      phase: "step_end",
      turn: 1,
      step: 1,
      usage: { inputTokens: 6000, cacheReadTokens: 3200, cacheWriteTokens: 0, outputTokens: 40, totalTokens: 9240 },
    }),
    JSON.stringify({
      type: "status",
      phase: "step_end",
      turn: 1,
      step: 2,
      usage: { inputTokens: 500, cacheReadTokens: 9200, cacheWriteTokens: 0, outputTokens: 20, totalTokens: 9720 },
    }),
    JSON.stringify({ type: "final", sessionId: "sess-1", reason: { kind: "completed" }, text: "OK" }),
  ].join("\n");

  const dsh = parseDshOutput(dshStdout, 4.129);
  assert.equal(dsh.ok, true);
  assert.equal(dsh.session_id, "sess-1");
  assert.equal(dsh.response, "OK");
  assert.equal(dsh.steps, 2);
  assert.equal(dsh.duration_seconds, 4.13);
  assert.deepEqual(dsh.usage, {
    uncached_input_tokens: 6500,
    cache_read_tokens: 12400,
    cache_write_tokens: 0,
    prompt_tokens: 18900,
    output_tokens: 60,
    thinking_tokens: 0,
    total_tokens: 18960,
  });

  // Non-completed final reason records an explicit error message
  const dshCanceled = parseDshOutput(
    JSON.stringify({ type: "final", sessionId: "sess-2", reason: { kind: "cancelled" }, text: "" }),
    1.2,
  );
  assert.equal(dshCanceled.ok, false);
  assert.match(String(dshCanceled.error), /cancelled/);
});

test("e2e-run resolves DeepSeek peak/off-peak windows, Gemini/Claude families, overrides, and USD cost", async () => {
  const mod = await loadTool();
  const isDeepSeekPeakUtc = mod.isDeepSeekPeakUtc as (d: Date) => boolean;
  const resolvePrice = mod.resolvePrice as (
    m: string,
    opts?: Record<string, unknown>,
  ) => { rate: Record<string, number> | null; pricingKey: string | null };
  const estimateCostUsd = mod.estimateCostUsd as (u: Record<string, number>, r: Record<string, number> | null) => number | null;
  const parsePriceOverride = mod.parsePriceOverride as (s: string) => { model: string; rate: Record<string, number> };

  // Mon 08:00 UTC -> peak; Sun 08:00 UTC -> off-peak; Mon 12:00 UTC -> off-peak
  assert.equal(isDeepSeekPeakUtc(new Date("2026-12-07T08:00:00Z")), true);
  assert.equal(isDeepSeekPeakUtc(new Date("2026-12-06T08:00:00Z")), false);
  assert.equal(isDeepSeekPeakUtc(new Date("2026-12-07T12:00:00Z")), false);

  const peak = resolvePrice("deepseek-flash", { deepseekWindow: "peak" });
  const offpeak = resolvePrice("deepseek-flash", { deepseekWindow: "offpeak" });
  assert.equal(peak.pricingKey, "deepseek-flash (peak)");
  assert.equal(offpeak.pricingKey, "deepseek-flash (off-peak)");
  assert.equal(
    estimateCostUsd(
      { uncached_input_tokens: 10000, cache_read_tokens: 100000, cache_write_tokens: 0, output_tokens: 1000 },
      peak.rate,
    ),
    0.0048,
  );
  assert.equal(
    estimateCostUsd(
      { uncached_input_tokens: 10000, cache_read_tokens: 100000, cache_write_tokens: 0, output_tokens: 1000 },
      offpeak.rate,
    ),
    0.0024,
  );

  // Suffix stripping on agy model slugs (Gemini + Claude)
  const gem = resolvePrice("gemini-4-hydrogen-medium");
  assert.equal(gem.pricingKey, "gemini-4-hydrogen");
  assert.equal(
    estimateCostUsd(
      { uncached_input_tokens: 10000, cache_read_tokens: 20000, cache_write_tokens: 0, output_tokens: 1000 },
      gem.rate,
    ),
    0.024,
  );
  const claude = resolvePrice("claude-sonnet-5-5-high");
  assert.equal(claude.pricingKey, "claude-sonnet-5-5");
  assert.equal(
    estimateCostUsd(
      { uncached_input_tokens: 100_000, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 10_000 },
      claude.rate,
    ),
    0.3,
  );

  // Unknown or 'default' model returns null cost instead of guessing
  assert.equal(resolvePrice("default").rate, null);
  assert.equal(resolvePrice("mystery-model-99").rate, null);
  assert.equal(estimateCostUsd({ uncached_input_tokens: 1000, output_tokens: 100 }, null), null);

  // Custom --price override (and empty segment rejection)
  assert.throws(() => parsePriceOverride("foo=1,,3"), /Invalid --price/);
  const { model, rate } = parsePriceOverride("custom-x=1.0,0.1,5.0");
  const resolvedCustom = resolvePrice("custom-x", { overrides: { [model]: rate } });
  assert.equal(resolvedCustom.pricingKey, "custom-x (override)");
  assert.equal(
    estimateCostUsd({ uncached_input_tokens: 1_000_000, cache_read_tokens: 0, output_tokens: 1_000_000 }, resolvedCustom.rate),
    6,
  );
});

test("e2e-run provisions and cleans up isolated agy HOME and builds dsh patch YAML cleanly", async (t) => {
  const mod = await loadTool();
  const createIsolatedAgyHome = mod.createIsolatedAgyHome as (
    pluginDir: string | null,
  ) => { homeDir: string; cleanup: () => void };
  const buildDshPatchYaml = mod.buildDshPatchYaml as (opts: Record<string, unknown>) => string;
  const parseCliArgs = mod.parseCliArgs as (argv: string[]) => Record<string, unknown>;

  const staged = createIsolatedAgyHome(REPO);
  t.after(() => staged.cleanup());
  const stagedRoot = path.join(staged.homeDir, ".gemini", "config", "plugins", "sim-harness");
  assert.ok(fs.existsSync(path.join(stagedRoot, "package.json")));
  assert.ok(fs.existsSync(path.join(stagedRoot, "plugin.json")));
  assert.ok(fs.existsSync(path.join(stagedRoot, "mcp_config.json")));
  assert.ok(fs.existsSync(path.join(stagedRoot, "dist", "mcp.js")));
  assert.ok(fs.existsSync(path.join(stagedRoot, "skills", "sim", "SKILL.md")));
  staged.cleanup();
  assert.equal(fs.existsSync(staged.homeDir), false);

  const empty = createIsolatedAgyHome(null);
  t.after(() => empty.cleanup());
  assert.deepEqual(fs.readdirSync(path.join(empty.homeDir, ".gemini", "config", "plugins")), []);
  empty.cleanup();
  assert.equal(fs.existsSync(empty.homeDir), false);

  // DSH patch YAML
  const patch = buildDshPatchYaml({ pluginDir: REPO, dshModel: "deepseek-v4-pro", stateDir: "/tmp/dsh-state" });
  assert.ok(patch.includes("id: sim-harness"));
  assert.ok(patch.includes(path.join(REPO, "dist", "index.js")));
  assert.ok(patch.includes("deepseek-v4-pro"));
  assert.ok(patch.includes("id: session-persistence-jsonl"));
  assert.ok(patch.includes("/tmp/dsh-state/sessions"));
  assert.ok(patch.includes("id: storage-json"));
  assert.ok(patch.includes("/tmp/dsh-state/storages"));
  assert.ok(patch.includes("id: session-title-llm"));
  assert.equal(buildDshPatchYaml({ pluginDir: null, dshModel: "deepseek-flash" }), "");

  // CLI arg validation
  const parsed = parseCliArgs(["--harness", "dsh", "--prompt", "hi", "--expect-regex", "^OK$"]);
  assert.equal(parsed.harness, "dsh");
  assert.equal(parsed.prompt, "hi");
  assert.throws(() => parseCliArgs(["--harness", "bogus", "--prompt", "hi"]), /Invalid --harness/);
  assert.throws(() => parseCliArgs([]), /Missing required --prompt/);
});
