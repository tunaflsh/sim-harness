# sim-harness

> Inspired by Self-Improvement Memory (SIM) from Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026).

An **experiment log** for coding agents across Antigravity, DSH, Claude Code, Codex CLI, Cursor, OpenCode, and Gemini CLI.

Long-running and multi-agent coding sessions tend to fail in two ways:
1. Agents repeat failed approaches or break old fixes because Git history is too noisy to mine before every change.
2. Agents rebuild duplicate helper scripts because existing scripts are not documented as discoverable skills.

`sim-harness` gives agents a shared log of tested attempts and their observed outcomes—you onboard a repo once, then work normally. **This repository is actively developed and improved using `sim-harness` itself** (see [Improved Using Itself](#improved-using-itself) and [`.sim/ledger.json`](.sim/ledger.json)).

## Install

Requires Node.js 20+ (zero runtime dependencies).

- **Antigravity:**
  ```bash
  agy plugin install https://github.com/tunaflsh/sim-harness
  ```
- **DSH:**
  ```bash
  dsh plugin add github:tunaflsh/sim-harness
  ```
- **Claude Code, Codex CLI, OpenCode, Cursor, Gemini CLI:**
  Link the skills and register the MCP server:
  ```bash
  ln -s /path/to/sim-harness/skills/sim ~/.agents/skills/sim
  ln -s /path/to/sim-harness/skills/sim-propose ~/.agents/skills/sim-propose
  ln -s /path/to/sim-harness/skills/sim-select ~/.agents/skills/sim-select
  ```
  ```json
  {
    "mcpServers": {
      "sim-harness": {
        "command": "node",
        "args": ["/path/to/sim-harness/dist/mcp.js"]
      }
    }
  }
  ```
- **Optional global CLI:** `pnpm add -g github:tunaflsh/sim-harness` (not required for plugin installs).

## Usage

1. Run **`/sim`** in a repository.
2. The agent inspects the repo—instruction files, build footprint, scripts, skills, git history, and notes—and reviews how to set up SIM, consolidate helper scripts, and record past experiment outcomes before writing any files.
3. Work normally. Every session sees a minimal 2-line reminder in `AGENTS.md` to pull the SIM briefing (`summary`, with `extra_cwds` across multi-repo setups) at task start and after compaction, where repo-specific recording and tooling policies and prior outcomes are loaded on demand.
4. For non-trivial changes with competing designs, algorithms, or coupled variables, run **`/sim-propose`** (powered by `propose`) to lock a `goal` and reproducible benchmark or verification baseline, provision 2–16 isolated linked Git worktrees, dispatch parallel workers, and delegate unbiased selection via **`/sim-select`** so `sim-selector` pulls `propose` status directly and calls `select` to land one winner (or dismiss all) and clean up automatically.

## Improved Using Itself

`sim-harness` dogfoods its own ledger, tool-skill gate, and multi-worktree proposal/selection loop:

- **Self-selected proposal architecture (`P5`):** The `propose` tool, `/sim-propose` workflow, and `/sim-select` handoff were designed and chosen via a 3-worktree proposal batch evaluated by an unbiased selector.
- **Empirically optimized agent-facing text (`P6`):** Five competing text revisions—spanning aggressive schema compression (`-45%`), lean briefings, inline summary expansion, and workflow-clarifying expansion—were benchmarked across 36 live Mock E2E runs (`n=3` trials each on Antigravity `agy` and DeepSeek `dsh` via [`tools/e2e-run.mjs`](tools/e2e-run.mjs)). Unbiased `sim-selector` promoted the clarifying-expansion candidate, reducing combined estimated API cost by **17.1%** (`$0.133 -> $0.110`), prompt tokens by **21.2%** (`523.5k -> 412.4k`), and output tokens by **24.9%** (`16.1k -> 12.1k`) at 6/6 task pass rate.
- **Live ledger & tool-gate dogfooding (`P2`–`P17`):** Real Git worktree, rebase-conflict, traceability, usage-telemetry, unified `record` + `check_tools` workflow, anti-wave-dumping guardrails, and subagent frontmatter pitfalls discovered during development are recorded in [`.sim/ledger.json`](.sim/ledger.json), and commits to [`tools/`](tools/) are gated by the repo's own staged `pre-commit` check against [`.agents/skills/`](.agents/skills/).

## How It Works

- **Experiment log, pending queue, traceability & proposal batches (`.sim/ledger.json`, `.sim/queue.json`, `.sim/proposals.json`, `.sim/usage.jsonl`):** `record` defaults to safely staging a candidate attempt `Q#` in `.sim/queue.json` with verified Git provenance without touching `.sim/ledger.json` or Git, hidden from workers until accepted. Solo agents and top-level coordinators pass `promote: true` on `record` to record and auto-commit `.sim/ledger.json` in one call, or review queued `Q#` entries with `promote: true`, `dismiss: true`, or `continue: true`—cherry-picking `base..tip` onto primary, capturing landed SHAs, or excising unpushed commits via `reset`/`rebase` while remapping stacked queue entries and coordinating across parallel agents with `.sim/.lock`. `propose` (`prepare` / `status`) manages parallel linked-worktree batches with a locked `goal`, candidate diff stats, and runtime anti-recursion and symlinked-`node_modules` checks; `select` picks one winner or `dismiss_all: true`, records optional `falsified` entries under the same shared `P#` (with optional `problem_id`/`name` override), and cleans up all batch worktrees. Proposal worktree placement stays untracked and host-local, resolving from `git config --local sim.proposeDir` > `SIM_PROPOSE_DIR` > `git config --global sim.proposeDir` > `<tmpdir>` `tmpfs` default, using `.sim/worktrees/b#-#` in-repo or `sim-<project>-<hash>/b#-#` under shared mounts and `<tmpdir>`, and `select` removes empty `.sim/worktrees/` or per-project subdirectories after closing a batch. Local tool telemetry logs to `.sim/usage.jsonl` and is inspected via CLI `sim stats`.
- **Cache-safe instructions:** Writes a minimal 2-line static reminder into your instruction file (`AGENTS.md`, `CLAUDE.md`, or `GEMINI.md`) during onboarding; ledger updates and `queue_rule`/`tool_rule`/`tools_dir` changes never rewrite instruction files or bust the LLM prompt cache.
- **Budgeted & multi-workspace briefings:** Agents pull full summaries while each repo's ledger fits within 16k chars, switching automatically to a 1-line index with on-demand drill-down as history grows; passing `extra_cwds` (`--extra-cwds`) combines multiple SIM workspaces in one call with shared rules printed once.
- **Direct skill edits, worker drafts & staged pre-commit gate:** Solo agents and top-level coordinators edit `.agents/skills/<name>/SKILL.md` directly and keep skills updated alongside code changes; subagents and workers draft skill updates in `.sim/skill-drafts/<name>.md` for coordinator acceptance or dismissal via `check_tools` (`promote: true` / `dismiss: true`). An optional staged Git `pre-commit` hook runs `sim check-tools --staged --strict` to block committing undocumented `tools/` entries or broken `SKILL.md` frontmatter.

For architecture, ledger schema, and the full agent tool / CLI reference, see [DESIGN.md](DESIGN.md).

## Development

```bash
pnpm install
pnpm run build
pnpm test
```
