# sim-harness

> Inspired by Self-Improvement Memory (SIM) from Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026).

An **experiment log** for coding agents across Antigravity, DSH, Claude Code, Codex CLI, Cursor, OpenCode, and Gemini CLI.

Long-running and multi-agent coding sessions tend to fail in two ways:
1. Agents repeat failed approaches or break old fixes because Git history is too noisy to mine before every change.
2. Agents rebuild duplicate helper scripts because existing scripts are not documented as discoverable skills.

`sim-harness` gives agents a shared log of tested attempts and their observed outcomes—you onboard a repo once, then work normally.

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
2. The agent inspects the repo—instruction files, scripts, skills, git history, and notes—and reviews how to set up SIM, consolidate helper scripts, and record past experiment outcomes before writing any files.
3. Work normally. Every session sees a short reminder in `AGENTS.md` to pull the SIM briefing at task start and after compaction, record observed outcomes of tested attempts, and keep reusable helper scripts documented.
4. For non-trivial changes with competing designs, run **`/sim-propose`** (powered by `propose`) to lock a `goal` and Mock E2E baseline, provision isolated linked Git worktrees, dispatch parallel workers, and delegate unbiased selection via **`/sim-select`** so `sim-selector` pulls `propose` status directly and calls `select` to land one winner (or dismiss all) and clean up automatically.

## How It Works

- **Experiment log, pending queue & proposal batches (`.sim/ledger.json`, `.sim/queue.json`, `.sim/proposals.json`):** Every new attempt is staged via `queue` (`Q#`, auto-capturing verified Git base/tip commits and worktree provenance)—hidden from workers until accepted—and reviewed by the coordinator (or solo agent) via `promote` to accept into `.sim/ledger.json` (cherry-picking `base..tip` onto primary and cleaning up) or drop/excise commits via `reset`/`rebase` (remapping stacked queue entries and reporting any cherry-pick or rebase conflicts to resolve), coordinated across parallel agents and Git worktrees with `.sim/.lock`. `propose` (`prepare` / `status`) manages parallel linked-worktree batches with a locked `goal`, candidate diff stats, and runtime anti-recursion and symlinked-`node_modules` checks; `select` picks one winner (or `dismiss_all: true`), records optional `falsified` entries, and automatically promotes, dismisses, and cleans up all batch worktrees.
- **Cache-safe instructions:** Writes a short static reminder into your instruction file (`AGENTS.md`, `CLAUDE.md`, or `GEMINI.md`) during onboarding; ledger updates never modify instruction files or bust the LLM prompt cache.
- **Budgeted briefings:** Agents pull full summaries while the ledger fits within 16k chars, switching automatically to a 1-line index with on-demand drill-down as history grows.
- **Staged script check & draft promotion:** Agents draft tool skill docs in `.sim/skill-drafts/<stem>.md` without busting active skill caches, promote (or dismiss) finalized drafts into `.agents/skills/<stem>/SKILL.md` via `promote`, and an optional staged Git `pre-commit` hook prevents committing undocumented scripts in `tools/`.

For architecture, ledger schema, and the full agent tool / CLI reference, see [DESIGN.md](DESIGN.md).

## Development

```bash
pnpm install
pnpm run build
pnpm test
```
