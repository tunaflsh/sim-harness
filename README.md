# sim-harness

Portable **Self-Improvement Memory (SIM)** ledger + **tools/ → SKILL.md** gate for
human-in-the-loop, multi-session, multi-agent engineering. Zero runtime dependencies
(Node.js 20+ ESM, compiled from TypeScript), zero LLM outer loop, and harness-agnostic:
agents are instructed (via the `/sim` skill and a 100% static pointer — or optional size-capped
snapshot — synced into a managed block of `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, or
`.agents/rules/`) to run `sim summary` at the start of every task. See [DESIGN.md](DESIGN.md).

- **Only evaluated evidence**: entries are created only by `sim log` (or bulk `sim import`) with
  an evaluated verdict (`falsified | partial | fixed | regressed`). It is not a TODO list.
- **No arbitrary `active`/`resolved` split**: problems have only `archived: boolean` (default
  `false`). All non-archived problems rank equally by `--focus` → `--tag` → most recently
  updated (`updated_at`), displaying verdict counts (`2 falsified, 1 fixed`). Logging against an
  archived problem fails with a clear hint unless `--reopen` is passed.
- **Cache-friendly pull-only default (`push_max_chars: 0`)**: editing always-on instruction
  files mid-session invalidates the LLM input prompt cache, and harnesses commonly truncate
  files beyond 24 KB (24,000 bytes) or demote always-on files above ~20k aggregate tokens to
  path pointers. By default (`push_max_chars: 0`), `sim init` writes a **100% static** pointer
  block leading with "Run `sim summary` first" (with zero dynamic counts), so `sim log`,
  `sim rule-out`, `sim archive`, `sim import`, and tool additions leave `AGENTS.md`
  byte-identical with zero mtime change. Users who want pushed snapshots can opt in with
  `--push-max-chars 6000` (optionally with `--no-auto-sync` and manual `sim sync` between
  sessions); omitted snapshot entries show explicit `+N more ... run sim summary` counts and
  oversized files warn on stderr.
- **Push-Index + Pull-Detail**: `sim summary` pushes everything while it fits
  `summary_budget_chars`. Beyond that, top-ranked problems expand and every remaining
  non-archived problem compresses to a 1-line index entry (`sim show P#` pulls full history).
- **Multi-agent safe**: all mutating ledger and sync operations coordinate through `.sim/.lock`
  with jittered retry, timeout, and stale-lock recovery so parallel agents never clobber
  `next_id`, `ledger.json`, or synced instruction files.
- **Harness-agnostic staged tool gate**: `sim check-tools --staged` verifies only staged files
  under `tools_dir` (so unstaged WIP scripts in `tools/` never block unrelated commits), and
  `sim install-git-hook` idempotently wires it into `.git/hooks/pre-commit`.
- **Existing-project onboarding**: `sim import <batch.json> [--dry-run] [--archive-resolved]`
  and the `/sim onboard` skill procedure canonicalize existing repos cleanly.

## Install

Single flat repository root — installs directly across ecosystems without nested adapters:

### CLI (`sim` on `PATH`)

```bash
# Global install via pnpm (builds dist/ via prepare)
pnpm add -g github:<owner>/sim-harness

# Or from a local checkout
pnpm install
pnpm run build
pnpm link --global
```

### Agent Skill / Plugin

- **Antigravity** (root `plugin.json` + `skills/sim/SKILL.md`, validated with `agy plugin validate --strict .`):
  ```bash
  agy plugin install https://github.com/<owner>/sim-harness
  ```
- **DSH / Cordis** (root `package.json` + `cordis.patch.yml`):
  ```bash
  dsh plugin add github:<owner>/sim-harness
  ```
- **Codex CLI, Claude Code, OpenCode, Cursor, Gemini CLI**: instruction files (`AGENTS.md`,
  `CLAUDE.md`, `GEMINI.md`, `.agents/rules/`) are read natively. To expose the `/sim` skill
  globally, symlink `skills/sim` into your harness's skills directory, e.g.:
  ```bash
  ln -s "$PWD/skills/sim" ~/.agents/skills/sim
  ```

## Quickstart

```bash
cd my-project
sim init                                   # or /sim init: 4 tailoring questions -> flags
sim install-git-hook                       # optional: enforce SKILL.md on staged tools/ commits
sim log --name "Reflections dark on case_04" \
  --hypothesis "Viewport Y-flip missing" --change "Flipped projection Y" \
  --predicted "Orientation matches reference" --observed "Geometry inverted; still dark" \
  --verdict falsified --reverted --evidence captures/p1_a1.png --tags vulkan
sim rule-out P1 "Projection Y-flip (inverts geometry, brightness unchanged)"
sim summary                                # full briefing (agents run this first)
sim show P1                                # full history (including optional harness/model audit tags)
sim find "y-flip" --include-archived
sim check-tools                            # verify all tools/ scripts have SKILL.md docs
sim check-tools --staged                   # verify only staged files in tools/
sim archive P1                             # hide from default briefing, still searchable
sim log --id P1 --reopen ...               # explicitly reopen and log against an archived problem
sim import batch.json --dry-run            # validate + preview bulk onboarding import
```

## CLI Commands

| Command | Purpose |
|---|---|
| `init` | Create or reconfigure `.sim/config.json` + `.sim/ledger.json`, apply VCS mode, sync. Re-running only changes passed flags; the ledger is never overwritten. |
| `log` | Record an evaluated attempt (`--id P#` or `--name`; normalized names dedup). Fails on archived problems unless `--reopen` is passed. Optional `--harness` / `--model` audit tags. |
| `rule-out P# "..."` | Add a distilled 1-line dead end (replaces prior falsified attempts in the briefing; later ones stay visible). |
| `archive P#` / `unarchive P#` | Toggle `archived: boolean` to hide or restore a problem in the default briefing. |
| `merge SRC DST` | Merge duplicates chronologically and record alias `SRC -> DST`. |
| `import <batch.json> [--dry-run] [--archive-resolved] [--json]` | Atomically validate, deduplicate, and bulk-import problems, attempts, and `ruled_out[]` rollups (followed by auto-sync). |
| `summary [--focus P#] [--tag t] [--budget N]` | Print the full briefing (pull path; never capped by `push_max_chars`). |
| `show P# [--json]` | Full attempt history (including optional `harness` / `model` provenance). |
| `find [query] [--tag] [--verdict] [--include-archived] [--json]` | Search problems and attempts (exit 1 when nothing matches). |
| `check-tools [--staged] [--json] [--strict] [--no-sync]` | Verify `tools_dir` scripts have valid `SKILL.md` docs (`--staged` checks only staged files via `git diff --cached`). |
| `install-git-hook` | Idempotently add a fenced `sim check-tools --staged --strict` block to `.git/hooks/pre-commit`, preserving existing hooks. |
| `sync` | Re-render managed blocks (static pointer when `push_max_chars: 0`, or capped snapshot when `push_max_chars > 0`) across all configured `sync_targets`; warns about oversized instruction files. |

Pass `-C DIR` with any command to target a specific project; otherwise the nearest parent with
`.sim/config.json` is used. `SIM_HARNESS` / `SIM_MODEL` optionally populate audit provenance
for `log`.

## Development & Tests

```bash
pnpm install
pnpm run build
pnpm test
agy plugin validate --strict .
```
