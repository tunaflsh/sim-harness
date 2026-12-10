---
name: e2e-run
description: Run reproducible mock E2E prompts against agy and/or dsh with isolated candidate sim-harness plugin staging, exact token usage tracking, and estimated USD API cost. Use when benchmarking or validating proposal candidates in sim-harness.
---

# e2e-run

Use `tools/e2e-run.mjs` to run reproducible mock E2E prompts against `agy`, `dsh`, or both while tracking exact token usage and estimated USD API cost.

## Common Usage

Run both `agy` and `dsh` against a candidate worktree after building `dist/` with `pnpm run build`:

```bash
tools/e2e-run.mjs \
  --plugin-dir /tmp/sim-propose-sim-harness/b1-1 \
  --workspace /tmp/my-mock-repo \
  --prompt "Call sim summary, then reply DONE." \
  --allow-tools \
  --expect-regex "DONE"
```

Compare a clean zero-plugin baseline against a candidate in JSON:

```bash
tools/e2e-run.mjs --harness both --no-plugin --prompt "Reply with OK only." --json
tools/e2e-run.mjs --harness both --plugin-dir . --prompt "Reply with OK only." --json
```

## Key Options
- `--harness agy|dsh|both` (default: `both`): Which harness(es) to execute.
- `--prompt TEXT` / `--prompt-file PATH`: Prompt to send.
- `--workspace DIR`: Existing mock repo or workspace; defaults to a fresh temp dir deleted on exit unless `--keep-workspace` is passed.
- `--plugin-dir DIR`: Candidate `sim-harness` worktree to stage (default: this repo).
  - For `agy`: provisions an isolated temporary `HOME` containing only `<tmpHome>/.gemini/config/plugins/sim-harness/` so the candidate's MCP server, skills, agent, and rules load without colliding with global `~/.gemini/config/plugins/sim-harness/` or modifying `<workspace>`. Authentication continues via the OS Secret Service keyring over D-Bus.
  - For `dsh`: passes a temporary `--patch` YAML pointing at `<plugin-dir>/dist/index.js`.
- `--no-plugin`: Run a clean zero-plugin baseline on both `agy` (empty isolated `HOME` plugins dir) and `dsh` (no `--patch`).
- `--agy-model SLUG` (default: `gemini-4-hydrogen-medium`) / `--dsh-model NAME` (default: `deepseek-flash`): Pin models for apples-to-apples comparisons.
- `--deepseek-window auto|peak|offpeak` (default: `auto` from UTC clock) & `--price MODEL=in,cacheRead,out[,cacheWrite]`: Override USD/1M rate card.
- `--allow-tools`: Pass `--dangerously-skip-permissions` (`agy`) and `--approval-policy never` (`dsh`).
- `--expect-regex RE`: Exit `1` if any harness's final response fails to match.
- `--json`: Emit structured JSON report (`runs[]`, `totals`, raw token counts, and `est_cost_usd`).
