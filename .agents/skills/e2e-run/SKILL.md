---
name: e2e-run
description: Run reproducible mock E2E prompts against agy and/or dsh with isolated candidate sim-harness plugin staging, exact token usage tracking, and estimated USD API cost. Use when benchmarking or validating proposal candidates in sim-harness.
---

# e2e-run

Use `tools/e2e-run.mjs` to run reproducible mock E2E prompts against `agy`, `dsh`, or both while tracking exact token usage and estimated USD API cost.

## Common Usage

Run both `agy` and `dsh` against a candidate worktree (remember to run `pnpm run build` in the candidate first):

```bash
tools/e2e-run.mjs \
  --plugin-dir /tmp/sim-propose-sim-harness/b1-1 \
  --workspace /tmp/my-mock-repo \
  --prompt "Call sim summary, then reply DONE." \
  --allow-tools \
  --expect-regex "DONE"
```

Compare `dsh` baseline (without `sim-harness`) vs candidate in JSON:

```bash
tools/e2e-run.mjs --harness dsh --no-plugin --prompt "Reply with OK only." --json
tools/e2e-run.mjs --harness dsh --plugin-dir . --prompt "Reply with OK only." --json
```

## Key Options
- `--harness agy|dsh|both` (default: `both`): Which harness(es) to execute.
- `--prompt TEXT` / `--prompt-file PATH`: Prompt to send.
- `--workspace DIR`: Existing mock repo or workspace; defaults to a fresh temp dir deleted on exit (`--keep-workspace` retains it).
- `--plugin-dir DIR`: Candidate `sim-harness` worktree to stage (default: this repo).
  - For `agy`: copies the built plugin bundle into `<workspace>/.agents/plugins/sim-harness/` (overriding global `~/.gemini/config/plugins/sim-harness/` cleanly without touching global config) and restores `<workspace>` on exit.
  - For `dsh`: passes a temporary `--patch` YAML pointing at `<plugin-dir>/dist/index.js`.
- `--no-plugin`: Skip staging the candidate plugin (clean baseline on `dsh`; note global plugins remain active on `agy`).
- `--agy-model SLUG` (default: `gemini-4-hydrogen-medium`) / `--dsh-model NAME` (default: `deepseek-flash`): Pin models for apples-to-apples comparisons.
- `--deepseek-window auto|peak|offpeak` (default: `auto` from UTC clock) & `--price MODEL=in,cacheRead,out[,cacheWrite]`: Override USD/1M rate card.
- `--allow-tools`: Pass `--dangerously-skip-permissions` (`agy`) and `--approval-policy never` (`dsh`).
- `--expect-regex RE`: Exit `1` if any harness's final response fails to match.
- `--json`: Emit structured JSON report (`runs[]`, `totals`, raw token counts, and `est_cost_usd`).
