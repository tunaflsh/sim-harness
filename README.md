# sim-harness

Portable **Self-Improvement Memory (SIM)** ledger + **tools/ → SKILL.md** gate for
human-in-the-loop, multi-session, multi-agent engineering. Zero dependencies (Python 3.10+
stdlib), zero LLM outer loop, and no session hooks needed: agents are told (by the `/sim` skill
and a size-capped snapshot synced into a managed block of `AGENTS.md`) to run `sim summary` at
the start of every task. See [DESIGN.md](DESIGN.md).

- **Only evaluated evidence**: entries are created by `sim log` with a verdict
  (`falsified | partial | fixed | regressed`). It is not a TODO list.
- **Pull first, push a capped snapshot**: harnesses truncate big instruction files (Antigravity
  replaces `AGENTS.md` above 24 KB, or AGENTS.md + rules above ~20k tokens, with path pointers),
  so `sim summary` is the authoritative briefing. The synced block starts with "Run `sim summary`
  first" and never exceeds `push_max_chars` (default 6000; `0` = pointer only). Whatever doesn't
  fit is replaced by a `+N more ... run sim summary` count. `sync`/writes warn on stderr when
  those limits are exceeded.
- **Push-Index + Pull-Detail**: `sim summary` shows everything while it fits
  `summary_budget_chars`. Past that, recent/focused active problems are expanded and every
  other non-archived problem becomes a 1-line index entry (nothing is dropped). `sim show P#`
  gives the full detail.
- **Tool gate**: every reusable script in `tools/` needs `.agents/skills/<name>/SKILL.md`.

## Install

```bash
./install.sh --dry-run      # preview
./install.sh                # symlink adapters/antigravity -> ~/.gemini/config/plugins/sim-harness
./install.sh --uninstall    # remove the symlink (only if it points here)
export PATH="$PWD/bin:$PATH"  # gives you `sim` (or: python3 core/sim_cli.py ...)
```

**Antigravity**: the plugin provides the `/sim` skill (its description tells agents to run
`sim summary`, which still works when `AGENTS.md` was truncated) and an optional `Stop` hook that
blocks finishing while `tools/` has undocumented scripts (only when `tool_gate_mode` is `enforce`).
Sync into `AGENTS.md` *or* `.agents/rules/sim-harness.md`, not both: both count toward the
~20k-token context limit.

**DSH, Codex CLI, OpenCode, Cursor, Claude Code**: `AGENTS.md` (or `CLAUDE.md`) is read
natively. To expose the `/sim` skill, link `skills/sim` into the harness's skills directory,
e.g. `ln -s "$PWD/skills/sim" ~/.agents/skills/sim`. Put `bin/` on the agent's `PATH` so the
"run `sim summary`" instruction works as written.

## Quickstart

```bash
cd my-project
sim init                                   # or /sim init: 4 tailoring questions -> flags
sim log --name "Reflections dark on case_04" \
  --hypothesis "Viewport Y-flip missing" --change "Flipped projection Y" \
  --predicted "Orientation matches reference" --observed "Geometry inverted; still dark" \
  --verdict falsified --reverted --evidence captures/p1_a1.png --tags vulkan
sim rule-out P1 "Projection Y-flip (inverts geometry, brightness unchanged)"
sim summary                                # the full briefing (agents run this first)
sim show P1                                # full history
sim find "y-flip" --include-archived
sim check-tools                            # exit 1 if tools/ lacks SKILL.md docs
sim status P1 archived                     # drop from the briefing, still searchable
```

| Command | Purpose |
|---|---|
| `init` | Create or reconfigure `.sim/config.json` + `.sim/ledger.json`, apply VCS mode, sync. Re-running only changes the flags you pass, and the ledger is never overwritten. |
| `log` | Record an evaluated attempt (`--id P#` or `--name`; normalized names dedup). |
| `rule-out P# "..."` | Add a distilled 1-line dead end (it replaces the falsified attempts recorded so far in the briefing; later ones stay visible). |
| `status P# active\|resolved\|archived` | Change problem status. |
| `merge SRC DST` | Merge duplicates chronologically and record the alias `SRC -> DST`. |
| `summary [--focus P#] [--tag t] [--budget N]` | Print the full briefing (the pull path; never capped by `push_max_chars`). |
| `show P# [--json]` | Full attempt history. |
| `find [query] [--tag] [--verdict] [--include-archived] [--json]` | Search (exit 1 when nothing matches). |
| `check-tools [--json] [--strict]` | Verify the tool gate. |
| `sync` | Re-render managed blocks (capped at `push_max_chars`) in all `sync_targets`; warns about truncation-sized files. |

Use `-C DIR` with any command to point it at a specific project. Otherwise the nearest parent with
`.sim/config.json` is used. `SIM_HARNESS` / `SIM_MODEL` set the default provenance for `log`.

## Tests

```bash
python3 -m pytest tests/
```
