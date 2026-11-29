# sim-harness

> **Inspired by:** Self-Improvement Memory (SIM) from Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026).

Self-Improvement Memory for coding agents — works standalone and as an Antigravity / DSH plugin.

Long-running, multi-session, and multi-agent coding runs hit two recurring failure modes:
1. **Repeating falsified hypotheses & regressing past fixes** — chronological Git history grows unnavigable, and fresh agents rarely check it before retrying dead ends.
2. **Rebuilding duplicate helper tools** — agents write one-off inspection, capture, or diff scripts without documenting them as skills, so later agents rebuild the same utilities.

`sim-harness` solves both with a zero-dependency Node.js CLI (`sim`), an open `/sim` skill, and a staged Git `pre-commit` gate—usable from **Antigravity, DSH, Claude Code, Codex CLI, Cursor, OpenCode**, or your terminal. See [DESIGN.md](DESIGN.md) for the full architecture.

---

## Key Features

- **Problem-grouped experiment memory:** Records tested hypotheses and fixes in `.sim/ledger.json` (grouped by problem ID with predicted vs. observed outcomes and path pointers to logs/captures), so agents see what already failed or succeeded without digging through raw Git history.
- **Prompt-cache-friendly by default:** Editing always-on instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.agents/rules/`) mid-session invalidates the LLM input prompt cache. By default (`push_max_chars: 0`), `sim init` writes a **static** pointer block telling agents to pull `sim summary`—so ledger writes never touch instruction files or bust your cache. *(Opt-in pushed snapshots remain available via `--push-max-chars 6000`.)*
- **Compact Push-Index + Pull-Detail briefings:** `sim summary` renders every non-archived problem in full while within `summary_budget_chars` (default `3500`); beyond that, top-ranked problems (`--focus` → `--tag` → most recently updated) expand and all remaining ones compress to 1-line index entries (`sim show P#` pulls full history). `sim rule-out` distills many dead ends into 1-line bullets.
- **Explicit archiving:** Problems stay visible with their verdict counts (`2 falsified, 1 fixed`) until explicitly archived (`sim archive P#` / `sim unarchive P#`). Logging against an archived problem is blocked unless `--reopen` is passed.
- **Multi-agent safe:** All writes coordinate through `.sim/.lock` (with retry, timeout, and stale-lock recovery) so parallel agents never clobber problem IDs or `ledger.json`.
- **Automatic tool documentation (`tools/` → `SKILL.md`):** Keeps a live catalog of reusable project scripts by checking that every script in `tools/` has a matching `.agents/skills/<name>/SKILL.md` (and listing registered tools in `sim summary` so agents reuse them instead of rebuilding them). `sim install-git-hook` enforces this in `.git/hooks/pre-commit`, checking only staged files so another agent's in-progress script never blocks unrelated commits.
- **Existing-repo onboarding:** `/sim onboard` and `sim import <batch.json> --dry-run` distill existing Git history, notes, and scattered helper scripts into a clean ledger and skill set.

---

## Install

Single flat repository root with zero runtime dependencies (Node.js 20+):

### 1. Agent Plugin / Skill (includes bundled CLI)

- **Antigravity** (root `plugin.json` + `skills/sim/SKILL.md`):
  ```bash
  agy plugin install https://github.com/tunaflsh/sim-harness
  ```
- **DSH / Cordis** (root `package.json` + `cordis.patch.yml`):
  ```bash
  dsh plugin add github:tunaflsh/sim-harness
  ```
- **Claude Code, Codex CLI, OpenCode, Cursor, Gemini CLI:**
  Instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) are read natively. Link the canonical skill into your harness's skills directory, e.g.:
  ```bash
  ln -s /path/to/sim-harness/skills/sim ~/.agents/skills/sim
  ```

> **Note on `sim` on `PATH`:** Both `agy plugin install` and `dsh plugin add` bundle `dist/cli.js` right alongside `skills/sim/SKILL.md` (and `sim install-git-hook` records that path as a fallback in `.git/hooks/pre-commit`), so agents can invoke `node <plugin-dir>/dist/cli.js` without a separate global install. Installing `sim` globally below is optional, but recommended so both you and agents can run short `sim <command>` calls from any directory.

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
sim init                                   # or run /sim init for interactive setup
sim install-git-hook                       # enforce SKILL.md on staged tools/ commits
```

### Recording & reading attempts

```bash
# Log a falsified hypothesis (creates P1 automatically)
sim log --name "Reflections dark on case_04" \
  --hypothesis "Viewport Y-flip missing" \
  --change "Flipped projection Y in reflection_pass.cpp" \
  --predicted "Orientation matches reference" \
  --observed "Geometry inverted; still dark" \
  --verdict falsified --reverted --evidence captures/p1_a1.png --tags vulkan

# Distill repeated dead ends into a compact 1-line rollup
sim rule-out P1 "Projection Y-flip (inverts geometry, brightness unchanged)"

# Pull briefings & inspect history
sim summary                                # agents run this at task start & after compaction
sim summary --focus P1                     # expand a specific problem
sim show P1                                # full history + evidence paths
sim find "y-flip" --include-archived       # search across all problems (including archived)

# Retire settled problems from the default briefing
sim archive P1
sim log --id P1 --reopen ...               # explicitly reopen if it regresses later
```

### Existing project with prior logs or scripts

Run **`/sim onboard`** in your agent session (or build a `batch.json` and preview with `sim import batch.json --dry-run [--archive-resolved]`). The agent mines existing Git history/notes into evaluated attempts, reports duplicate scripts for consolidation, and generates missing `.agents/skills/<name>/SKILL.md` files.

---

## Attempt Verdicts

| Verdict | Mark | Meaning |
|---|---|---|
| `falsified` | `✗` | Approach did not produce the predicted result (usually `--reverted`). Do not repeat without new contradicting evidence. |
| `partial` | `◐` | Partial progress kept in place; remaining gap still needs work. |
| `fixed` | `✓` | Solved and verified; acts as a regression guard for future edits. |
| `regressed` | `↺` | Degraded another area or re-broke a previously fixed problem. |

---

## CLI Reference

| Command | Purpose |
|---|---|
| `init` | Create or update `.sim/config.json` + `.sim/ledger.json`, apply VCS mode (`tracked` or `.git/info/exclude`), and sync managed instruction blocks. Re-running only updates passed flags; the ledger is never overwritten. |
| `log` | Record an evaluated attempt (`--id P#` or `--name`; normalized names dedup). Blocks on archived problems unless `--reopen` is passed. Optional `--harness` / `--model` audit tags (or `$SIM_HARNESS` / `$SIM_MODEL`). |
| `rule-out P# "..."` | Add a distilled 1-line dead end (collapses prior falsified attempts in briefings; newer attempts stay visible). |
| `archive P#` / `unarchive P#` | Hide or restore a problem in default briefings. |
| `merge SRC DST` | Merge duplicate problems chronologically and record alias `SRC -> DST`. |
| `import <file\|-> [--dry-run] [--archive-resolved] [--json]` | Atomically validate, deduplicate, and bulk-import problems, attempts, and `ruled_out[]` rollups. |
| `summary [--focus P#] [--tag t] [--budget N]` | Print the authoritative agent-first briefing (problems + registered `tools/`). |
| `show P# [--json]` | Print full attempt history, files, evidence paths, and optional provenance. |
| `find [query] [--tag] [--verdict] [--include-archived] [--json]` | Search problems and attempts (exits `1` when nothing matches). |
| `check-tools [--staged] [--json] [--strict] [--no-sync]` | Verify scripts in `tools_dir` have valid `SKILL.md` frontmatter (`--staged` checks only staged files via `git diff --cached`). |
| `install-git-hook` | Idempotently insert `sim check-tools --staged --strict` into `.git/hooks/pre-commit`, preserving existing shell hooks. |
| `sync` | Re-render managed `<!-- SIM:START --> ... <!-- SIM:END -->` blocks across configured `sync_targets` and warn if instruction files exceed ~24 KB or ~20k aggregate tokens. |

Pass `-C <dir>` to any command to target a specific project; otherwise `sim` walks up to the nearest `.sim/config.json`.

---

## Development & Tests

```bash
pnpm install
pnpm run build
pnpm test
agy plugin validate --strict .
```
