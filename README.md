# sim-harness

> **Inspired by:** Self-Improvement Memory (SIM) from Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026).

Self-Improvement Memory for coding agents across Antigravity, DSH, Claude Code, Codex CLI, Cursor, OpenCode, and Gemini CLI.

Long-running, multi-session, and multi-agent coding runs hit two recurring failure modes:
1. **Repeating falsified hypotheses & regressing past fixes:** Chronological Git history grows hard to navigate, and fresh agents rarely check it before retrying dead ends.
2. **Rebuilding duplicate helper tools:** Agents write one-off inspection, capture, or diff scripts without documenting them as skills, so later agents rebuild the same utilities.

`sim-harness` is memory for coding agents so they don't lose track of a project across sessions, compactions, or parallel workers—not a command suite for humans to memorize. It provides a per-project experiment ledger (`.sim/ledger.json`), a single `/sim` onboarding skill, a unified `sim` agent tool (native in DSH, stdio MCP in Antigravity and other MCP clients), a staged Git `pre-commit` tool-documentation gate, and an optional `sim` CLI under the hood. See [DESIGN.md](DESIGN.md) for the full architecture.

---

## Install

Requires Node.js 20+ (zero runtime dependencies).

### Agent Harness Setup

- **Antigravity:**
  ```bash
  agy plugin install https://github.com/tunaflsh/sim-harness
  ```
  Automatically wires the `sim-harness` MCP server and `/sim` skill.
- **DSH:**
  ```bash
  dsh plugin add github:tunaflsh/sim-harness
  ```
  Automatically wires the native `sim` tool and `/sim` skill.
- **Claude Code, Codex CLI, OpenCode, Cursor, Gemini CLI:**
  Instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) are read natively. Link `skills/sim` and optionally add `dist/mcp.js` to your client's MCP configuration:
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

> Plugin installs bundle everything required (including the `pre-commit` hook runner); installing `sim` globally below is optional for direct terminal use.

### Optional: Global CLI on `PATH`

```bash
# Global install from GitHub via pnpm
pnpm add -g github:tunaflsh/sim-harness

# Or from a local checkout
pnpm install && pnpm run build && pnpm link --global
```

---

## Quickstart

### In an agent session

1. Install the plugin (or link `skills/sim` + MCP server).
2. Run **`/sim`** once in a repository: the agent inspects your codebase (instruction files, scripts, skills, git history, and notes) and presents a thorough, plain-English onboarding plan—covering where agent reminders live, helper scripts to consolidate/document, useful free-form `key=value` context pairs (`meta`), and any historical experiments to seed—and waits for your explicit approval before writing anything.
3. Work normally: agents automatically pull briefings at task start (and after compaction), inspect relevant history, attach context pairs and tags, log tested attempts, and keep reusable helper scripts documented.

### Under the Hood: Using the CLI Directly (Scripts, Hooks, or Manual Inspection)

```bash
# Initialize a project and install the staged pre-commit tool check
cd my-project
sim init
sim install-git-hook

# Log a falsified attempt (creates P1 automatically; reverted defaults to true)
sim log --name "Connection pool deadlocks under concurrent reconnects" \
  --what "Replaced mutex with RWLock in src/db/pool.ts suspecting reader contention" \
  --observed "Still deadlocks under 20 concurrent workers; lock upgrade stalls" \
  --verdict falsified --evidence logs/p1_a1_trace.txt \
  --tags db concurrency --meta repro="pnpm test -- pool"

# Keep a falsified diagnostic change intentionally (--no-reverted)
sim log --id P1 \
  --what "Added lock-wait timing counters to pool checkout path" \
  --observed "Wait spikes only on reconnect storm; counters kept for diagnostics" \
  --verdict falsified --no-reverted

# Pull briefings & inspect history
sim summary
sim summary --tag db                       # filter briefing to matching tag(s)
sim show P1 P2                             # full history for one or more problems (or P1,P2)
sim find "rwlock" --include-archived       # search across all problems (including archived)

# Retire settled problems from the default briefing
sim archive P1
sim log --id P1 --reopen ...               # reopen explicitly if it regresses later
```

---

## Attempt Verdicts

| Verdict | Mark | Default `reverted` | Meaning |
|---|---|---|---|
| `falsified` | `✗` | `true` (`--no-reverted` to opt out) | Approach did not work. Do not repeat without new contradicting evidence. |
| `partial` | `◐` | `false` (`--reverted` to opt in) | Partial progress kept in place; remaining gap still needs work. |
| `fixed` | `✓` | `false` (`--reverted` to opt in) | Solved and verified; acts as a regression guard for future edits. |
| `regressed` | `↺` | `false` (`--reverted` to opt in) | Degraded another area or re-broke a previously fixed problem. |

---

## Under the Hood: Agent Tool & Optional CLI

All 12 operations are exposed via the single `sim` agent tool and the optional `sim` CLI (for shell scripts, Git hooks, or manual ledger inspection):

| Tool `action` | CLI Command | Purpose |
|---|---|---|
| `init` | `init` | Create or update `.sim/config.json` + `.sim/ledger.json`, apply VCS mode (`tracked` or `.git/info/exclude`), sync managed instruction blocks, and warn if `tools_dir` has undocumented scripts. Ledger is never overwritten. |
| `log` | `log` | Record an evaluated attempt (`what`, `observed`, `verdict`, optional `predicted`, free-form `meta` `key=value` pairs; `id` or `name`). `falsified` defaults `reverted: true`. Blocks on archived problems unless `reopen` / `--reopen`. |
| `archive` / `unarchive` | `archive P#` / `unarchive P#` | Hide or restore a problem in default briefings. |
| `merge` | `merge SRC DST` | Merge duplicate problems chronologically and record alias `SRC -> DST`. |
| `import` | `import <file\|-> [--dry-run] [--archive-resolved] [--json]` | Atomically validate, deduplicate, and bulk-import problems and attempts. |
| `summary` | `summary [--tag t] [--budget N]` | Print the SIM briefing of evaluated problems (all in full within budget, or a 1-line index of all visible problems when over budget). |
| `show` | `show P# [P# ...] [--json]` | Print full attempt history, files, evidence paths, and optional provenance for one or more problems (`id` also accepts `"P1,P3"`). |
| `find` | `find [query] [--tag] [--verdict] [--include-archived] [--json]` | Search problems and attempts (CLI exits `1` when nothing matches). |
| `check_tools` | `check-tools [--staged] [--json] [--strict]` | Verify scripts in `tools_dir` have valid `SKILL.md` frontmatter (`--staged` checks only staged files via `git diff --cached`). |
| `install_git_hook` | `install-git-hook` | Idempotently insert the staged tool check into `.git/hooks/pre-commit`, preserving existing shell hooks. |
| `sync` | `sync` | Re-render managed `<!-- SIM:START --> ... <!-- SIM:END -->` pointer blocks across configured `sync_targets` and warn if instruction files exceed ~24 KB or ~20k aggregate tokens. |

In DSH, `cwd` defaults to the active session workspace automatically. Pass `cwd` explicitly on MCP calls (or `-C <dir>` on CLI calls) to target a specific project; otherwise the CLI walks up to the nearest `.sim/config.json`.

---

## Development & Tests

```bash
pnpm install
pnpm run build
pnpm test                # runs unit, lock, MCP stdio, DSH/Cordis, CLI E2E, and agy plugin validate --strict .
```
