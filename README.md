# sim-harness

> **Inspired by:** Self-Improvement Memory (SIM) from Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026).

Self-Improvement Memory for coding agents — works standalone (CLI + zero-dependency stdio MCP server) and as an Antigravity / DSH plugin.

Long-running, multi-session, and multi-agent coding runs hit two recurring failure modes:
1. **Repeating falsified hypotheses & regressing past fixes** — chronological Git history grows unnavigable, and fresh agents rarely check it before retrying dead ends.
2. **Rebuilding duplicate helper tools** — agents write one-off inspection, capture, or diff scripts without documenting them as skills, so later agents rebuild the same utilities.

`sim-harness` solves both with a zero-dependency Node.js CLI (`sim`), a single-tool stdio MCP server (`dist/mcp.js`), an open `/sim` skill, and a staged Git `pre-commit` gate—usable from **Antigravity, DSH, Claude Code, Codex CLI, Cursor, OpenCode**, or your terminal. See [DESIGN.md](DESIGN.md) for the full architecture.

---

## Key Features

- **Problem-grouped experiment memory:** Records tested attempts in `.sim/ledger.json` (grouped by problem ID with `what` was tried, `observed` outcome, `verdict`, optional `predicted`, and path pointers to logs/captures). `falsified` attempts default `reverted: true` (opt out with `--no-reverted` / `reverted: false`).
- **Native single-tool MCP server (`sim`):** Zero-dependency JSON-RPC 2.0 stdio MCP server (`src/mcp.ts` → `dist/mcp.js`) exposing one compact `sim` tool (`init`, `summary`, `log`, `show`, `find`, `archive`, `unarchive`, `merge`, `import`, `check_tools`, `install_git_hook`, `sync`) with `init` options grouped under `config` to keep system-prompt schema overhead low and explicit workspace `cwd` support. Agents prefer calling `sim` natively when available; the CLI remains the human + Git `pre-commit` surface.
- **Prompt-cache-friendly by default:** Editing always-on instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.agents/rules/`) mid-session invalidates the LLM input prompt cache. By default (`push_max_chars: 0`), `sim init` writes a **static** pointer block telling agents to pull the briefing—so ledger writes never touch instruction files or bust your cache. *(Opt-in pushed snapshots remain available via `--push-max-chars 6000`.)*
- **Compact Push-Index + Pull-Detail briefings:** `sim summary` renders every non-archived problem in full while within `summary_budget_chars` (default `16000`, matching a full ~10–15 problem SIM / ~4k tokens); beyond that, top-ranked problems (`--focus` → `--tag` → most recently updated) expand and all remaining ones compress to 1-line index entries (`sim show P#` pulls full history).
- **Explicit archiving:** Problems stay visible with their verdict counts (`2 falsified, 1 fixed`) until explicitly archived (`sim archive P#` / `sim unarchive P#`). Logging against an archived problem is blocked unless `--reopen` is passed.
- **Multi-agent safe:** All writes across MCP, DSH, and CLI coordinate through `.sim/.lock` (with retry, timeout, and stale-lock recovery) so parallel agents never clobber problem IDs or `ledger.json`.
- **Automatic tool documentation (`tools/` → `SKILL.md`):** Keeps a live catalog of reusable project scripts by checking that every script in `tools/` has a matching `.agents/skills/<name>/SKILL.md` (and listing registered tools in the briefing). `sim install-git-hook` enforces this in `.git/hooks/pre-commit`, checking only staged files and embedding the bundled `dist/cli.js` fallback so commits work even without a global CLI install.
- **Existing-repo onboarding:** `/sim onboard` and `sim import <batch.json> --dry-run` distill existing Git history, notes, and scattered helper scripts into a clean ledger and skill set.

---

## Install

Single flat repository root with zero runtime dependencies (Node.js 20+):

### 1. Agent Plugin / MCP Server / Skill (includes bundled CLI)

- **Antigravity** (root `plugin.json` + `mcp_config.json` + `skills/sim/SKILL.md`):
  ```bash
  agy plugin install https://github.com/tunaflsh/sim-harness
  ```
  Automatically wires the `sim-harness` stdio MCP server (`dist/mcp.js`) and `/sim` skill.
- **DSH / Cordis** (root `package.json` + `cordis.patch.yml`):
  ```bash
  dsh plugin add github:tunaflsh/sim-harness
  ```
  `apply(ctx)` registers the `/sim` skill (`ctx.skills`), the native `sim` agent tool (`ctx.tools`, or `ctx.mcp` fallback), and the interactive `/sim` slash command (`ctx.commands`). If you prefer mounting the stdio MCP server explicitly via `@deepseek-ai/dsh-mcp-client` in `cordis.patch.yml`:
  ```yaml
  - id: mcp-sim-harness
    name: '@deepseek-ai/dsh-mcp-client'
    config:
      serverName: sim-harness
      transport: stdio
      command: node
      args: ['/path/to/sim-harness/dist/mcp.js']
  ```
- **Claude Code, Codex CLI, OpenCode, Cursor, Gemini CLI:**
  Instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) are read natively. Link the canonical skill and optionally register `dist/mcp.js` in your client's MCP config:
  ```bash
  ln -s /path/to/sim-harness/skills/sim ~/.agents/skills/sim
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

> **Note on `sim` on `PATH`:** Both `agy plugin install` and `dsh plugin add` bundle `dist/mcp.js` and `dist/cli.js` alongside `skills/sim/SKILL.md` (and `install_git_hook` / `sim install-git-hook` embeds `dist/cli.js` as a fallback in `.git/hooks/pre-commit`), so no separate global install is required. Installing `sim` globally below is optional, and convenient for direct terminal use.

### 2. Optional: Global `sim` CLI on `PATH`

```bash
# Global install from GitHub via pnpm
pnpm add -g github:tunaflsh/sim-harness

# Or from a local checkout
pnpm install && pnpm run build && pnpm link --global
```

---

## Quickstart

### New project

```bash
cd my-project
sim init                                   # or call MCP sim { action: "init", cwd: "." }
sim install-git-hook                       # enforce SKILL.md on staged tools/ commits
```

### Recording & reading attempts

```bash
# Log a falsified attempt (creates P1 automatically; reverted defaults to true)
sim log --name "Connection pool deadlocks under concurrent reconnects" \
  --what "Replaced mutex with RWLock in src/db/pool.ts suspecting reader contention" \
  --observed "Still deadlocks under 20 concurrent workers; lock upgrade stalls" \
  --verdict falsified --evidence logs/p1_a1_trace.txt --tags db concurrency

# Keep a falsified diagnostic change intentionally (--no-reverted)
sim log --id P1 \
  --what "Added lock-wait timing counters to pool checkout path" \
  --observed "Wait spikes only on reconnect storm; counters kept for diagnostics" \
  --verdict falsified --no-reverted

# Pull briefings & inspect history
sim summary                                # agents prefer MCP sim { action: "summary", cwd }
sim summary --focus P1                     # expand a specific problem
sim show P1                                # full history + evidence paths
sim find "rwlock" --include-archived       # search across all problems (including archived)

# Retire settled problems from the default briefing
sim archive P1
sim log --id P1 --reopen ...               # explicitly reopen if it regresses later
```

### Existing project with prior logs or scripts

Run **`/sim onboard`** in your agent session (or build a `batch.json` and preview with `sim import batch.json --dry-run [--archive-resolved]`). The agent mines existing Git history/notes into evaluated attempts, reports duplicate scripts for consolidation, and generates missing `.agents/skills/<name>/SKILL.md` files.

---

## Attempt Verdicts

| Verdict | Mark | Default `reverted` | Meaning |
|---|---|---|---|
| `falsified` | `✗` | `true` (`--no-reverted` to opt out) | Approach did not work. Do not repeat without new contradicting evidence. |
| `partial` | `◐` | `false` (`--reverted` to opt in) | Partial progress kept in place; remaining gap still needs work. |
| `fixed` | `✓` | `false` (`--reverted` to opt in) | Solved and verified; acts as a regression guard for future edits. |
| `regressed` | `↺` | `false` (`--reverted` to opt in) | Degraded another area or re-broke a previously fixed problem. |

---

## MCP Tool & CLI Reference

All 12 operations are exposed via the single `sim` MCP tool (`action` + `cwd`) and the `sim` CLI:

| MCP `action` | CLI Command | Purpose |
|---|---|---|
| `init` | `init` | Create or update `.sim/config.json` + `.sim/ledger.json`, apply VCS mode (`tracked` or `.git/info/exclude`), and sync managed instruction blocks. Ledger is never overwritten. |
| `log` | `log` | Record an evaluated attempt (`what`, `observed`, `verdict`, optional `predicted`; `id` or `name`). `falsified` defaults `reverted: true`. Blocks on archived problems unless `reopen` / `--reopen`. |
| `archive` / `unarchive` | `archive P#` / `unarchive P#` | Hide or restore a problem in default briefings. |
| `merge` | `merge SRC DST` | Merge duplicate problems chronologically and record alias `SRC -> DST`. |
| `import` | `import <file\|-> [--dry-run] [--archive-resolved] [--json]` | Atomically validate, deduplicate, and bulk-import problems and attempts. |
| `summary` | `summary [--focus P#] [--tag t] [--budget N]` | Print the authoritative agent-first briefing (problems + registered `tools/`). |
| `show` | `show P# [--json]` | Print full attempt history, files, evidence paths, and optional provenance. |
| `find` | `find [query] [--tag] [--verdict] [--include-archived] [--json]` | Search problems and attempts (CLI exits `1` when nothing matches). |
| `check_tools` | `check-tools [--staged] [--json] [--strict] [--no-sync]` | Verify scripts in `tools_dir` have valid `SKILL.md` frontmatter (`--staged` checks only staged files via `git diff --cached`). |
| `install_git_hook` | `install-git-hook` | Idempotently insert staged tool check (with bundled `dist/cli.js` fallback) into `.git/hooks/pre-commit`, preserving existing shell hooks. |
| `sync` | `sync` | Re-render managed `<!-- SIM:START --> ... <!-- SIM:END -->` blocks across configured `sync_targets` and warn if instruction files exceed ~24 KB or ~20k aggregate tokens. |

Pass `cwd` on MCP calls (or `-C <dir>` on CLI calls) to target a specific project; otherwise `sim` walks up to the nearest `.sim/config.json`.

---

## Development & Tests

```bash
pnpm install
pnpm run build
pnpm test
agy plugin validate --strict .
```
