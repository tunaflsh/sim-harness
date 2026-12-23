#!/usr/bin/env node
/**
 * Reproducible mock E2E runner for sim-harness proposals across `agy` and `dsh`.
 *
 * Isolates a candidate plugin worktree per run (an isolated temporary `HOME`
 * with `.gemini/config/plugins/sim-harness/` for `agy` and a temporary
 * `--patch` overlay for `dsh`), parses exact token usage, and estimates USD
 * API cost from an explicit rate card.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PLUGIN_DIR = path.resolve(__dirname, "..");

export const DEFAULT_AGY_MODEL = "gemini-4-hydrogen-medium";
export const DEFAULT_DSH_MODEL = "deepseek-flash";
export const DEFAULT_TIMEOUT_SEC = 120;

/**
 * Reference API rates in USD per 1,000,000 tokens (verified Dec 2026).
 * Override any model on the CLI with `--price MODEL=in,cacheRead,out[,cacheWrite]`.
 * Raw token counts are always reported alongside estimated USD cost.
 */
export const PRICING_PER_1M = {
  // DeepSeek official API (peak: Mon-Fri 01:00-04:00 & 06:00-10:00 UTC)
  "deepseek-flash": { input: 0.3, cacheRead: 0.006, cacheWrite: 0.3, output: 1.2 },
  "deepseek-flash:offpeak": { input: 0.15, cacheRead: 0.003, cacheWrite: 0.15, output: 0.6 },
  "deepseek-v4-pro": { input: 1.32, cacheRead: 0.044, cacheWrite: 1.32, output: 3.96 },
  "deepseek-v4-pro:offpeak": { input: 0.66, cacheRead: 0.022, cacheWrite: 0.66, output: 1.98 },
  // Google Gemini API (output includes thinking tokens)
  "gemini-4-hydrogen": { input: 1.5, cacheRead: 0.075, cacheWrite: 1.5, output: 7.5 },
  "gemini-4-neon": { input: 3.0, cacheRead: 0.15, cacheWrite: 3.75, output: 15.0 },
  "gemini-4-carbon": { input: 4.0, cacheRead: 0.2, cacheWrite: 4.0, output: 20.0 },
  "gemini-3.8-flash": { input: 0.75, cacheRead: 0.075, cacheWrite: 0.75, output: 3.75 },
  "gemini-3.1-pro": { input: 2.0, cacheRead: 0.2, cacheWrite: 2.0, output: 12.0 },
  "gemini-2.5-flash": { input: 0.3, cacheRead: 0.03, cacheWrite: 0.3, output: 2.5 },
  "gemini-2.5-pro": { input: 1.25, cacheRead: 0.125, cacheWrite: 1.25, output: 10.0 },
  // Anthropic Claude API (available in agy models)
  "claude-sonnet-5-5": { input: 2.0, cacheRead: 0.1, cacheWrite: 2.5, output: 10.0 },
  "claude-opus-5-5": { input: 4.0, cacheRead: 0.2, cacheWrite: 5.0, output: 20.0 },
};

const PLUGIN_PAYLOAD_ITEMS = [
  "package.json",
  "plugin.json",
  "mcp_config.json",
  "bin",
  "dist",
  "skills",
  "agents",
  "rules",
];

export const HELP_TEXT = `Usage: tools/e2e-run.mjs --prompt TEXT [options]
       tools/e2e-run.mjs --prompt-file FILE [options]

Run reproducible mock E2E prompts against agy and/or dsh with candidate plugin
isolation, exact token tracking, and estimated USD API cost.

Options:
  --harness H          agy | dsh | both (default: both)
  --prompt TEXT        Prompt text to run
  --prompt-file PATH   Read prompt text from file
  --workspace DIR      Target workspace/mock repo (default: isolated temp dir)
  --plugin-dir DIR     Candidate sim-harness worktree/repo (default: this repo)
  --no-plugin          Skip candidate plugin staging (clean zero-plugin baseline on agy & dsh)
  --agy-model SLUG     Model for agy (default: ${DEFAULT_AGY_MODEL}; 'default' = account default)
  --dsh-model NAME     Model for dsh headless (default: ${DEFAULT_DSH_MODEL})
  --deepseek-window W  auto | peak | offpeak (default: auto from UTC clock)
  --price SPEC         Repeatable: MODEL=in,cacheRead,out[,cacheWrite] (USD / 1M tok)
  --timeout SEC        Per-harness timeout in seconds (default: ${DEFAULT_TIMEOUT_SEC})
  --allow-tools        Pass --dangerously-skip-permissions (agy) & --approval-policy never (dsh)
  --expect-regex RE    Fail run (exit 1) if response does not match regex
  --keep-workspace     Keep auto-created temp workspace on exit
  --json               Output machine-readable JSON
  -h, --help           Show this help
`;

export function isDeepSeekPeakUtc(date = new Date()) {
  const day = date.getUTCDay(); // 0=Sun .. 6=Sat
  if (day === 0 || day === 6) return false;
  const hour = date.getUTCHours();
  return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
}

export function normalizeModelFamily(model) {
  if (!model || model === "default") return "";
  const lower = String(model).trim().toLowerCase();
  if (Object.hasOwn(PRICING_PER_1M, lower)) return lower;
  const stripped = lower.replace(/-(low|medium|high|xhigh|max)$/, "");
  if (Object.hasOwn(PRICING_PER_1M, stripped)) return stripped;
  for (const key of Object.keys(PRICING_PER_1M)) {
    if (!key.includes(":") && lower.startsWith(`${key}-`)) return key;
  }
  return lower;
}

export function parsePriceOverride(spec) {
  const eq = spec.indexOf("=");
  if (eq <= 0) {
    throw new Error(`Invalid --price '${spec}'; expected MODEL=in,cacheRead,out[,cacheWrite]`);
  }
  const model = spec.slice(0, eq).trim().toLowerCase();
  const rawParts = spec.slice(eq + 1).split(",").map((p) => p.trim());
  const parts = rawParts.map((p) => (p === "" ? Number.NaN : Number(p)));
  if ((parts.length !== 3 && parts.length !== 4) || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    throw new Error(`Invalid --price '${spec}'; expected 3 or 4 non-negative numbers`);
  }
  const [input, cacheRead, output, cacheWrite = input] = parts;
  return { model, rate: { input, cacheRead, cacheWrite, output } };
}

export function resolvePrice(model, options = {}) {
  const { overrides = {}, deepseekWindow = "auto", now = new Date() } = options;
  if (!model || model === "default") return { rate: null, pricingKey: null };
  const lower = String(model).trim().toLowerCase();
  if (overrides[lower]) return { rate: overrides[lower], pricingKey: `${lower} (override)` };
  const family = normalizeModelFamily(lower);
  if (overrides[family]) return { rate: overrides[family], pricingKey: `${family} (override)` };

  if (family.startsWith("deepseek-")) {
    const peak =
      deepseekWindow === "peak"
        ? true
        : deepseekWindow === "offpeak"
          ? false
          : isDeepSeekPeakUtc(now);
    const key = peak ? family : `${family}:offpeak`;
    if (PRICING_PER_1M[key]) {
      return { rate: PRICING_PER_1M[key], pricingKey: peak ? `${family} (peak)` : `${family} (off-peak)` };
    }
  }
  if (PRICING_PER_1M[family]) {
    return { rate: PRICING_PER_1M[family], pricingKey: family };
  }
  return { rate: null, pricingKey: null };
}

export function estimateCostUsd(usage, rate) {
  if (!rate || !usage) return null;
  const uncachedIn = usage.uncached_input_tokens ?? 0;
  const cacheRead = usage.cache_read_tokens ?? 0;
  const cacheWrite = usage.cache_write_tokens ?? 0;
  const output = usage.output_tokens ?? 0;
  const usd =
    (uncachedIn * rate.input +
      cacheRead * rate.cacheRead +
      cacheWrite * (rate.cacheWrite ?? rate.input) +
      output * rate.output) /
    1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

export function parseAgyOutput(stdout) {
  const trimmed = String(stdout ?? "").trim();
  if (!trimmed) {
    throw new Error("Empty stdout from agy");
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const lines = trimmed.split(/\r?\n/).reverse();
    for (const line of lines) {
      const candidate = line.trim();
      if (!candidate.startsWith("{")) continue;
      try {
        parsed = JSON.parse(candidate);
        break;
      } catch {
        // continue searching backwards
      }
    }
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`Could not parse agy JSON output: ${trimmed.slice(0, 200)}`);
  }
  const u = parsed.usage ?? {};
  const uncachedInput = Number(u.input_tokens ?? 0);
  const cacheRead = Number(u.cache_read_tokens ?? 0);
  const cacheWrite = Number(u.cache_write_tokens ?? 0);
  const output = Number(u.output_tokens ?? 0);
  const thinking = Number(u.thinking_tokens ?? 0);
  const promptTotal = uncachedInput + cacheRead + cacheWrite;
  return {
    ok: parsed.status === "SUCCESS",
    status: String(parsed.status ?? "UNKNOWN"),
    error: parsed.status === "SUCCESS" ? null : String(parsed.error ?? parsed.status ?? "agy run failed"),
    conversation_id: parsed.conversation_id ?? null,
    response: String(parsed.response ?? "").trim(),
    steps: Number(parsed.num_turns ?? 1),
    duration_seconds:
      typeof parsed.duration_seconds === "number" ? Math.round(parsed.duration_seconds * 100) / 100 : null,
    usage: {
      uncached_input_tokens: uncachedInput,
      cache_read_tokens: cacheRead,
      cache_write_tokens: cacheWrite,
      prompt_tokens: promptTotal,
      output_tokens: output,
      thinking_tokens: thinking,
      total_tokens: promptTotal + output,
    },
  };
}

export function parseDshOutput(stdout, elapsedSeconds = null) {
  const lines = String(stdout ?? "").split(/\r?\n/);
  let sessionId = null;
  let response = "";
  let ok = false;
  let error = null;
  let steps = 0;
  let uncachedInput = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let output = 0;
  let sawEvent = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    sawEvent = true;
    if (ev.type === "session" && typeof ev.sessionId === "string") {
      sessionId = ev.sessionId;
    } else if (ev.type === "status" && ev.phase === "step_end" && ev.usage) {
      steps += 1;
      uncachedInput += Number(ev.usage.inputTokens ?? 0);
      cacheRead += Number(ev.usage.cacheReadTokens ?? 0);
      cacheWrite += Number(ev.usage.cacheWriteTokens ?? 0);
      output += Number(ev.usage.outputTokens ?? 0);
    } else if (ev.type === "final") {
      response = String(ev.text ?? "").trim();
      if (ev.reason?.kind === "completed") {
        ok = true;
      } else if (ev.reason?.kind === "error") {
        ok = false;
        error = String(ev.reason.error?.message ?? ev.reason.error?.code ?? "dsh run failed");
      } else if (ev.reason?.kind) {
        ok = false;
        error = `dsh ended with reason: ${String(ev.reason.kind)}`;
      }
    }
  }

  if (!sawEvent) {
    throw new Error(`Could not parse dsh NDJSON output: ${String(stdout ?? "").slice(0, 200)}`);
  }

  const promptTotal = uncachedInput + cacheRead + cacheWrite;
  return {
    ok,
    status: ok ? "SUCCESS" : "ERROR",
    error,
    session_id: sessionId,
    response,
    steps,
    duration_seconds: elapsedSeconds !== null ? Math.round(elapsedSeconds * 100) / 100 : null,
    usage: {
      uncached_input_tokens: uncachedInput,
      cache_read_tokens: cacheRead,
      cache_write_tokens: cacheWrite,
      prompt_tokens: promptTotal,
      output_tokens: output,
      thinking_tokens: 0,
      total_tokens: promptTotal + output,
    },
  };
}

export function buildDshPatchYaml(options = {}) {
  const { pluginDir = null, dshModel = DEFAULT_DSH_MODEL, stateDir = null } = options;
  const entries = [];
  if (pluginDir) {
    const entryPath = path.resolve(pluginDir, "dist", "index.js");
    if (!fs.existsSync(entryPath)) {
      throw new Error(`Candidate plugin entry not found: ${entryPath} (run 'pnpm run build' first)`);
    }
    entries.push(`- insert:\n    - id: sim-harness\n      name: ${JSON.stringify(entryPath)}`);
  }
  if (dshModel && dshModel !== DEFAULT_DSH_MODEL) {
    entries.push(`- id: agent-default-model\n  config:\n    model: ${JSON.stringify(dshModel)}`);
  }
  if (stateDir) {
    const resolvedState = path.resolve(stateDir);
    entries.push(
      `- id: session-persistence-jsonl\n  config:\n    root: ${JSON.stringify(path.join(resolvedState, "sessions"))}`,
    );
    entries.push(
      `- id: storage-json\n  config:\n    root: ${JSON.stringify(path.join(resolvedState, "storages"))}`,
    );
    entries.push(`- id: session-title-llm\n  disabled: true`);
  }
  return entries.length > 0 ? `${entries.join("\n")}\n` : "";
}

/**
 * Provision an isolated temporary `HOME` containing only the candidate plugin
 * under `<tmpHome>/.gemini/config/plugins/sim-harness/` (or no plugins when
 * `pluginDir` is null). Avoids global `sim-harness_mcp` name collisions while
 * keeping `<workspace>` and the user's real `~/.gemini/config/` untouched.
 */
export function createIsolatedAgyHome(pluginDir) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "sim-e2e-home-"));
  const pluginsDir = path.join(homeDir, ".gemini", "config", "plugins");
  fs.mkdirSync(pluginsDir, { recursive: true });

  if (pluginDir) {
    const resolvedPlugin = path.resolve(pluginDir);
    const manifestPath = path.join(resolvedPlugin, "plugin.json");
    const mcpEntryPath = path.join(resolvedPlugin, "dist", "mcp.js");
    try {
      if (!fs.existsSync(manifestPath)) {
        throw new Error(`Candidate plugin.json not found in ${resolvedPlugin}`);
      }
      if (!fs.existsSync(mcpEntryPath)) {
        throw new Error(`Candidate dist/mcp.js not found in ${resolvedPlugin} (run 'pnpm run build' first)`);
      }

      const targetDir = path.join(pluginsDir, "sim-harness");
      fs.mkdirSync(targetDir, { recursive: true });
      for (const item of PLUGIN_PAYLOAD_ITEMS) {
        const src = path.join(resolvedPlugin, item);
        if (!fs.existsSync(src)) continue;
        fs.cpSync(src, path.join(targetDir, item), { recursive: true });
      }
    } catch (err) {
      fs.rmSync(homeDir, { recursive: true, force: true });
      throw err;
    }
  }

  return {
    homeDir,
    cleanup: () => {
      fs.rmSync(homeDir, { recursive: true, force: true });
    },
  };
}

export function parseCliArgs(argv) {
  const opts = {
    harness: "both",
    prompt: null,
    promptFile: null,
    workspace: null,
    pluginDir: DEFAULT_PLUGIN_DIR,
    noPlugin: false,
    agyModel: DEFAULT_AGY_MODEL,
    dshModel: DEFAULT_DSH_MODEL,
    deepseekWindow: "auto",
    priceOverrides: {},
    timeoutSec: DEFAULT_TIMEOUT_SEC,
    allowTools: false,
    expectRegex: null,
    keepWorkspace: false,
    json: false,
    help: false,
  };

  const nextVal = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`Missing value for ${flag}`);
    return argv[i + 1];
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--harness") {
      opts.harness = nextVal(i++, arg);
    } else if (arg === "--prompt") {
      opts.prompt = nextVal(i++, arg);
    } else if (arg === "--prompt-file") {
      opts.promptFile = nextVal(i++, arg);
    } else if (arg === "--workspace") {
      opts.workspace = nextVal(i++, arg);
    } else if (arg === "--plugin-dir") {
      opts.pluginDir = nextVal(i++, arg);
    } else if (arg === "--no-plugin") {
      opts.noPlugin = true;
    } else if (arg === "--agy-model") {
      opts.agyModel = nextVal(i++, arg);
    } else if (arg === "--dsh-model") {
      opts.dshModel = nextVal(i++, arg);
    } else if (arg === "--deepseek-window") {
      opts.deepseekWindow = nextVal(i++, arg);
    } else if (arg === "--price") {
      const { model, rate } = parsePriceOverride(nextVal(i++, arg));
      opts.priceOverrides[model] = rate;
    } else if (arg === "--timeout") {
      const sec = Number(nextVal(i++, arg));
      if (!Number.isFinite(sec) || sec <= 0) throw new Error(`Invalid --timeout value`);
      opts.timeoutSec = sec;
    } else if (arg === "--allow-tools") {
      opts.allowTools = true;
    } else if (arg === "--expect-regex") {
      opts.expectRegex = nextVal(i++, arg);
    } else if (arg === "--keep-workspace") {
      opts.keepWorkspace = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (opts.help) return opts;
  if (!["agy", "dsh", "both"].includes(opts.harness)) {
    throw new Error(`Invalid --harness '${opts.harness}'; expected agy, dsh, or both`);
  }
  if (!["auto", "peak", "offpeak"].includes(opts.deepseekWindow)) {
    throw new Error(`Invalid --deepseek-window '${opts.deepseekWindow}'; expected auto, peak, or offpeak`);
  }
  if (opts.prompt && opts.promptFile) {
    throw new Error("Pass either --prompt or --prompt-file, not both");
  }
  if (opts.promptFile) {
    opts.prompt = fs.readFileSync(opts.promptFile, "utf8");
  }
  if (!opts.prompt || !opts.prompt.trim()) {
    throw new Error("Missing required --prompt or --prompt-file");
  }
  if (opts.expectRegex) {
    new RegExp(opts.expectRegex);
  }
  return opts;
}

function runAgy(workspaceDir, opts) {
  const isolated = createIsolatedAgyHome(opts.noPlugin ? null : opts.pluginDir);
  const notes = [];
  try {
    const args = ["-p", opts.prompt, "--output-format", "json", "--print-timeout", `${opts.timeoutSec}s`];
    if (opts.agyModel && opts.agyModel !== "default") {
      args.push("--model", opts.agyModel);
    }
    if (opts.allowTools) {
      args.push("--dangerously-skip-permissions");
    }

    const t0 = Date.now();
    const res = spawnSync("agy", args, {
      cwd: workspaceDir,
      encoding: "utf8",
      env: { ...process.env, HOME: isolated.homeDir },
      timeout: (opts.timeoutSec + 15) * 1000,
      maxBuffer: 50 * 1024 * 1024,
    });
    const elapsed = (Date.now() - t0) / 1000;

    if (res.error) {
      throw new Error(`Failed to run agy: ${res.error.message}`);
    }
    if (res.status !== 0 && !String(res.stdout ?? "").trim()) {
      throw new Error(`agy exited ${res.status}: ${String(res.stderr ?? "").trim().slice(0, 300)}`);
    }

    const parsed = parseAgyOutput(res.stdout);
    if (parsed.duration_seconds === null) {
      parsed.duration_seconds = Math.round(elapsed * 100) / 100;
    }
    const { rate, pricingKey } = resolvePrice(opts.agyModel, {
      overrides: opts.priceOverrides,
      deepseekWindow: opts.deepseekWindow,
    });
    const estCost = estimateCostUsd(parsed.usage, rate);
    return {
      harness: "agy",
      model: opts.agyModel,
      pricing_key: pricingKey,
      plugin_staged: !opts.noPlugin,
      ...parsed,
      est_cost_usd: estCost,
      notes,
    };
  } finally {
    isolated.cleanup();
  }
}

function runDsh(workspaceDir, opts) {
  const tmpPatchDir = fs.mkdtempSync(path.join(os.tmpdir(), "sim-e2e-dsh-"));
  try {
    const patchContent = buildDshPatchYaml({
      pluginDir: opts.noPlugin ? null : opts.pluginDir,
      dshModel: opts.dshModel,
      stateDir: tmpPatchDir,
    });
    const args = ["headless"];
    if (patchContent) {
      const patchFile = path.join(tmpPatchDir, "patch.yml");
      fs.writeFileSync(patchFile, patchContent, "utf8");
      args.push("--patch", patchFile);
    }
    args.push("--json");
    if (opts.allowTools) {
      args.push("--approval-policy", "never");
    }
    args.push(opts.prompt);

    const t0 = Date.now();
    const res = spawnSync("dsh", args, {
      cwd: workspaceDir,
      encoding: "utf8",
      timeout: (opts.timeoutSec + 15) * 1000,
      maxBuffer: 50 * 1024 * 1024,
    });
    const elapsed = (Date.now() - t0) / 1000;

    if (res.error) {
      throw new Error(`Failed to run dsh: ${res.error.message}`);
    }
    if ((res.status !== 0 || res.signal) && !String(res.stdout ?? "").trim()) {
      const why = res.signal ? `signal ${res.signal}` : `exit ${res.status}`;
      throw new Error(`dsh failed (${why}): ${String(res.stderr ?? "").trim().slice(0, 300)}`);
    }
    const parsed = parseDshOutput(res.stdout, elapsed);
    if (!parsed.ok && !parsed.error && (res.status !== 0 || res.signal)) {
      const why = res.signal ? `signal ${res.signal}` : `exit ${res.status}`;
      const errTail = String(res.stderr ?? "").trim().slice(0, 300);
      parsed.error = errTail ? `dsh failed (${why}): ${errTail}` : `dsh failed (${why})`;
    }
    const { rate, pricingKey } = resolvePrice(opts.dshModel, {
      overrides: opts.priceOverrides,
      deepseekWindow: opts.deepseekWindow,
    });
    const estCost = estimateCostUsd(parsed.usage, rate);
    return {
      harness: "dsh",
      model: opts.dshModel,
      pricing_key: pricingKey,
      plugin_staged: !opts.noPlugin,
      ...parsed,
      est_cost_usd: estCost,
      notes: [],
    };
  } finally {
    if (tmpPatchDir) fs.rmSync(tmpPatchDir, { recursive: true, force: true });
  }
}

function fmtUsd(usd) {
  if (usd === null || usd === undefined) return "n/a";
  return `$${usd.toFixed(6)}`;
}

function fmtNum(n) {
  return Number(n ?? 0).toLocaleString("en-US");
}

export function formatSummaryTable(report) {
  const lines = [];
  lines.push(
    `E2E Token & Cost Report (plugin: ${report.plugin_dir ?? "none"}, workspace: ${report.workspace})`,
  );
  lines.push(
    "| Harness | Model | Status | Steps | Uncached In | Cache Read | Prompt Total | Output (Think) | Duration | Est. Cost |",
  );
  lines.push("|---|---|---|---:|---:|---:|---:|---:|---:|---:|");

  for (const r of report.runs) {
    const u = r.usage;
    const outStr = u.thinking_tokens > 0 ? `${fmtNum(u.output_tokens)} (${fmtNum(u.thinking_tokens)})` : fmtNum(u.output_tokens);
    const durStr = r.duration_seconds !== null ? `${r.duration_seconds.toFixed(2)}s` : "n/a";
    const statusStr = r.expect_matched === false ? "MISMATCH" : r.status;
    lines.push(
      `| ${r.harness} | ${r.model} | ${statusStr} | ${r.steps} | ${fmtNum(u.uncached_input_tokens)} | ${fmtNum(u.cache_read_tokens)} | ${fmtNum(u.prompt_tokens)} | ${outStr} | ${durStr} | ${fmtUsd(r.est_cost_usd)} |`,
    );
  }

  if (report.runs.length > 1) {
    const t = report.totals;
    const totOutStr =
      t.thinking_tokens > 0 ? `${fmtNum(t.output_tokens)} (${fmtNum(t.thinking_tokens)})` : fmtNum(t.output_tokens);
    lines.push(
      `| **total** | — | ${report.ok ? "PASS" : "FAIL"} | ${t.steps} | ${fmtNum(t.uncached_input_tokens)} | ${fmtNum(t.cache_read_tokens)} | ${fmtNum(t.prompt_tokens)} | ${totOutStr} | ${t.duration_seconds.toFixed(2)}s | ${fmtUsd(t.est_cost_usd)} |`,
    );
  }

  const rateNotes = report.runs
    .filter((r) => r.pricing_key)
    .map((r) => `${r.harness}: ${r.pricing_key}`);
  if (rateNotes.length > 0) {
    lines.push(`Pricing rates applied: ${rateNotes.join("; ")} (estimates; raw tokens are ground truth).`);
  }
  for (const r of report.runs) {
    if (r.error) lines.push(`Error (${r.harness}): ${r.error}`);
    if (r.expect_matched === false) {
      lines.push(`Expectation failed (${r.harness}): response did not match /${report.expect_regex}/`);
    }
    for (const note of r.notes ?? []) {
      lines.push(`Note (${r.harness}): ${note}`);
    }
  }
  return lines.join("\n");
}

function summarizeTotals(runs) {
  let steps = 0;
  let uncachedInput = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let promptTokens = 0;
  let outputTokens = 0;
  let thinkingTokens = 0;
  let totalTokens = 0;
  let duration = 0;
  let allPriced = runs.length > 0;
  let costSum = 0;

  for (const r of runs) {
    steps += r.steps ?? 0;
    uncachedInput += r.usage.uncached_input_tokens;
    cacheRead += r.usage.cache_read_tokens;
    cacheWrite += r.usage.cache_write_tokens;
    promptTokens += r.usage.prompt_tokens;
    outputTokens += r.usage.output_tokens;
    thinkingTokens += r.usage.thinking_tokens;
    totalTokens += r.usage.total_tokens;
    duration += r.duration_seconds ?? 0;
    if (r.est_cost_usd === null) {
      allPriced = false;
    } else {
      costSum += r.est_cost_usd;
    }
  }

  return {
    steps,
    uncached_input_tokens: uncachedInput,
    cache_read_tokens: cacheRead,
    cache_write_tokens: cacheWrite,
    prompt_tokens: promptTokens,
    output_tokens: outputTokens,
    thinking_tokens: thinkingTokens,
    total_tokens: totalTokens,
    duration_seconds: Math.round(duration * 100) / 100,
    est_cost_usd: allPriced ? Math.round(costSum * 1_000_000) / 1_000_000 : null,
  };
}

export function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  const createdTempWorkspace = !opts.workspace;
  const workspaceDir = createdTempWorkspace
    ? fs.mkdtempSync(path.join(os.tmpdir(), "sim-e2e-ws-"))
    : path.resolve(opts.workspace);
  if (!fs.existsSync(workspaceDir) || !fs.statSync(workspaceDir).isDirectory()) {
    process.stderr.write(`error: workspace is not a directory: ${workspaceDir}\n`);
    return 2;
  }

  const harnesses = opts.harness === "both" ? ["agy", "dsh"] : [opts.harness];
  const expectRe = opts.expectRegex ? new RegExp(opts.expectRegex) : null;
  const runs = [];

  try {
    for (const h of harnesses) {
      let run;
      try {
        run = h === "agy" ? runAgy(workspaceDir, opts) : runDsh(workspaceDir, opts);
      } catch (err) {
        run = {
          harness: h,
          model: h === "agy" ? opts.agyModel : opts.dshModel,
          pricing_key: null,
          plugin_staged: !opts.noPlugin,
          ok: false,
          status: "ERROR",
          error: err instanceof Error ? err.message : String(err),
          response: "",
          steps: 0,
          duration_seconds: null,
          usage: {
            uncached_input_tokens: 0,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            prompt_tokens: 0,
            output_tokens: 0,
            thinking_tokens: 0,
            total_tokens: 0,
          },
          est_cost_usd: null,
          notes: [],
        };
      }
      if (expectRe && run.ok) {
        run.expect_matched = expectRe.test(run.response);
        if (!run.expect_matched) run.ok = false;
      }
      runs.push(run);
    }
  } finally {
    if (createdTempWorkspace && !opts.keepWorkspace) {
      fs.rmSync(workspaceDir, { recursive: true, force: true });
    }
  }

  const report = {
    ok: runs.every((r) => r.ok),
    plugin_dir: opts.noPlugin ? null : path.resolve(opts.pluginDir),
    workspace: createdTempWorkspace && !opts.keepWorkspace ? "<temp>" : workspaceDir,
    expect_regex: opts.expectRegex,
    runs,
    totals: summarizeTotals(runs),
  };

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatSummaryTable(report)}\n`);
  }
  return report.ok ? 0 : 1;
}

function isMainEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === __filename;
  }
}

if (isMainEntrypoint()) {
  process.exit(main());
}
