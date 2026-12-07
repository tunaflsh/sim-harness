---
name: sim
description: Self-Improvement Memory (SIM) ledger of evaluated attempts plus tools/ -> SKILL.md enforcement. In any project with a .sim/ directory, pull the SIM briefing at the start of every task and after context compaction — prefer calling the native `sim` MCP tool (`action: "summary"`, passing workspace `cwd`) when available, or run `sim summary`. Use for /sim init (initialize and onboard a project), /sim log (record tested attempts), /sim check (verify tools have SKILL.md), and before retrying an approach or building a helper script.
---

# /sim — evaluated SIM ledger & tool-skill gate

`sim-harness` keeps a per-project ledger of **evaluated** attempts (`.sim/ledger.json`) and
writes a static pull-pointer block into the managed `<!-- SIM:START --> ... <!-- SIM:END -->`
section of your configured instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`), so ledger
writes never edit instruction files or invalidate the LLM prompt cache. Only log attempts that
were actually tested.

## Start of every task: pull the SIM briefing

Before you start work in a project that has `.sim/` (and again after context compaction), pull
the current briefing:
- **Preferred (MCP tool):** Call `sim` with `{"action": "summary", "cwd": "<workspace-root>"}`
  (optionally `"tags": ["area"]` to filter to matching problems, or `"budget": 16000`).
- **CLI fallback:** Run `sim summary` (or `node <plugin-root>/dist/cli.js summary`).

When all visible problems fit within `summary_budget_chars` (default `16000`), `summary` renders
them in full. When the briefing exceeds the budget, `summary` switches to a 1-line index of all
visible problems so you can pull full details for one or more relevant IDs in a single call
(`action: "show"` with `"id": "P1,P3"` or `sim show P1 P3`) or narrow with `tags` / `find`.

The synced instruction-file block stays a tiny static pointer so the LLM input prompt cache stays
warm and always-on instruction files stay well under harness size limits (~24 KB per file / ~20k
aggregate tokens).

## Native `sim` MCP tool vs. CLI

**Prefer the `sim` MCP tool when available:**
- Single compact tool `sim` supporting 12 actions: `init`, `summary`, `log`, `show`, `find`,
  `archive`, `unarchive`, `merge`, `import`, `check_tools`, `install_git_hook`, `sync`.
- Pass `cwd` explicitly on MCP calls (an MCP server's own process cwd is usually the plugin
  directory, not the user's workspace; in DSH it defaults to the active session workspace).

**CLI surface (humans, Git `pre-commit`, or harnesses without MCP):**
- Use `sim <command>` if `sim` is on `PATH` (via `pnpm add -g` / `pnpm link --global`).
- Otherwise run the bundled CLI directly at `node ../../dist/cli.js <command>` resolved relative
  to this `SKILL.md` file (i.e. `node <plugin-root>/dist/cli.js <command>`)—no separate global
  CLI install is required after `agy plugin install` or `dsh plugin add`.
- Commands walk up to the nearest `.sim/config.json`; pass `-C <dir>` to be explicit.
- Both MCP and CLI share `.sim/.lock` automatically so parallel agents never clobber `next_id`,
  `ledger.json`, or synced instruction files.

## /sim init — initialize and onboard a project

Use `/sim init` both for fresh projects and when adopting `sim-harness` in an existing repository.
Follow these 3 steps in order:

### 1. Configure & initialize

Ask the user these 4 brief questions (offer the defaults), then call `sim` with `action: "init"`,
`cwd: "<workspace-root>"`, and optional `config: { ... }` (or run `sim init`), plus optional
`install_git_hook`:

1. **Optional metadata fields** to tag problems with (e.g. `repro`, `issue`, `metric`,
   `reference`). Default: none → omit `meta_fields`.
2. **Tools & skills convention**: `tools_dir` (default `"tools"`, `""` disables), `skills_dir`
   (default `".agents/skills"`), `tool_gate_mode` (`"enforce"` | `"warn"` | `"off"`), and whether
   to install the staged Git `pre-commit` hook (`action: "install_git_hook"` / `sim install-git-hook`).
3. **Summary budget**: `summary_budget_chars` (default `16000`, ~4k tokens; if `summary` exceeds
   this budget it switches from full entries to a 1-line index of all visible problems).
4. **VCS & sync targets**: `vcs_mode` (`"tracked"` commits `.sim/`, default; `"local"` uses
   `.git/info/exclude`, never `.gitignore`); `sync_targets` is a list of relative instruction file
   paths such as `["AGENTS.md"]` (default), `"CLAUDE.md"`, or `"GEMINI.md"`. Avoid duplicating
   the same block across multiple always-on files read by the same harness so you stay well within
   ~20k aggregate tokens.

MCP example (`config` keys: `project_name`, `meta_fields`, `tools_dir`, `skills_dir`,
`tool_gate_mode`, `summary_budget_chars`, `vcs_mode`, `sync_targets`, `force`):

```json
{
  "action": "init",
  "cwd": "<workspace-root>",
  "config": {
    "meta_fields": ["repro"],
    "tools_dir": "tools",
    "skills_dir": ".agents/skills",
    "tool_gate_mode": "enforce",
    "summary_budget_chars": 16000,
    "vcs_mode": "tracked",
    "sync_targets": ["AGENTS.md"]
  }
}
```

CLI equivalent:

```bash
sim init --meta-fields repro --tools-dir tools --skills-dir .agents/skills \
  --tool-gate-mode enforce --summary-budget-chars 16000 \
  --vcs-mode tracked --sync-target AGENTS.md
sim install-git-hook   # optional: idempotently adds staged tool-skill check to .git/hooks/pre-commit
```

Re-running `init` reconfigures (only passed options change); the ledger is never overwritten.
`init` and `sync` warn when a sync target exceeds 24 KB (24,000 bytes) or aggregate always-on
instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, plus configured `sync_targets`) exceed
~20k tokens, and `init` also emits a non-fatal warning if `tools_dir` already contains undocumented
scripts.

### 2. Run a read-only onboarding audit

Inspect the repository (read-only) for prior experiment history and helper scripts:
- Check recent/relevant git history (`git log --stat`, revert commits, PR/commit messages
  describing failed attempts or regressions).
- Scan project notes, docs, ADRs, issue/debug logs, and existing instruction files
  (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `docs/`) for already-tested hypotheses, dead ends,
  and fixes.
- Inventory scripts and helper tools across `tools/`, `scripts/`, `bin/`, or scattered root
  directories, noting overlapping/duplicate scripts and missing `<skills_dir>/<name>/SKILL.md`
  files.

If nothing exists to import or document (for example, on an empty or fresh repo), **stop here**.

### 3. Reviewable onboarding plan, import & tool documentation

When existing history or undocumented/duplicate scripts are found, present a reviewable plan to
the user (**do NOT bulk-mutate before approval**):
- Draft a reviewable `batch.json` containing only **evaluated** problems/attempts (never untested
  TODOs):
  ```json
  {
    "problems": [
      {
        "name": "Concise problem title",
        "tags": ["area"],
        "meta": {},
        "attempts": [
          {
            "what": "What was tried and why",
            "predicted": "Optional expected outcome",
            "observed": "Actual observed outcome",
            "verdict": "falsified",
            "files": ["src/..."],
            "evidence": ["..."],
            "timestamp": "2026-11-28T15:10:00Z"
          }
        ]
      }
    ]
  }
  ```
  (`reverted` defaults to `true` when `verdict` is `"falsified"` and `false` otherwise; set
  `"reverted": false` explicitly when a falsified diagnostic change was kept.)
- Dry-run validate via `sim` (`action: "import"`, `batch`, `dry_run: true`) or
  `sim import batch.json --dry-run [--archive-resolved]`.
- Show the user: (a) the proposed problems/attempts summary from `dry_run`, and (b) a
  **duplicate/undocumented-tool report** listing surviving tools to keep in `tools_dir`,
  redundant scripts to merge/delete, and missing `<skills_dir>/<name>/SKILL.md` files to create.
- After user approval:
  1. Import atomically via `sim` (`action: "import"`, `batch`, optional `archive_resolved: true`)
     or `sim import batch.json [--archive-resolved]`, then remove any temporary `batch.json`.
  2. Consolidate approved duplicate scripts into `tools_dir` and create
     `<skills_dir>/<name>/SKILL.md` (with `name` and `description` frontmatter) for every
     surviving tool that lacks one.
  3. Verify with `sim` (`action: "check_tools"`) / `sim check-tools` (and run `install_git_hook`
     if not already installed).

## /sim log — record an evaluated attempt

Before trying something, pull the briefing (`summary`) and inspect relevant history (`show` /
`find`). **Never repeat a `falsified` attempt without new contradicting evidence.**

After testing, record the outcome (1–2 sentence fields; raw logs go in `evidence` files):

```json
{
  "action": "log",
  "cwd": "<workspace-root>",
  "name": "Connection pool deadlocks under concurrent reconnects",
  "what": "Replaced mutex with RWLock in src/db/pool.ts suspecting reader contention",
  "observed": "Still deadlocks under 20 concurrent workers; lock upgrade stalls",
  "verdict": "falsified",
  "files": ["src/db/pool.ts"],
  "evidence": ["logs/p1_a1_trace.txt"],
  "tags": ["db", "concurrency"],
  "meta": { "repro": "pytest tests/test_pool.py" }
}
```

CLI equivalent:

```bash
sim log --name "Connection pool deadlocks under concurrent reconnects" \
  --what "Replaced mutex with RWLock in src/db/pool.ts suspecting reader contention" \
  --observed "Still deadlocks under 20 concurrent workers; lock upgrade stalls" \
  --verdict falsified --files src/db/pool.ts \
  --evidence logs/p1_a1_trace.txt --tags db concurrency \
  --meta repro="pytest tests/test_pool.py"
```

- Required fields: `what`, `observed`, `verdict` (`falsified` | `partial` | `fixed` | `regressed`).
  `predicted` is optional.
- `reverted` defaults: `falsified` defaults to `reverted: true` (pass `reverted: false` /
  `--no-reverted` when a diagnostic change or test was intentionally kept); `partial`, `fixed`,
  and `regressed` default `reverted: false` (pass `reverted: true` / `--reverted` to opt in).
- Use `id` / `--id P#` for an existing problem (aliases are followed); `name` / `--name` reuses
  an existing problem whose normalized name matches.
- `harness` and `model` are optional audit tags (omitted from compact briefings, shown in `show`;
  default from `$SIM_HARNESS` / `$SIM_MODEL`).
- Archiving: `archive` / `sim archive P#` hides a problem from default briefings; `unarchive` /
  `sim unarchive P#` restores it. Logging against an archived problem fails with a hint unless
  `reopen: true` / `--reopen` is passed.
- Deduplicate problems: `merge` / `sim merge <src> <dst>`.
- Reading: `summary` (`tags`, `budget`), `show` (one or more IDs, e.g. `sim show P1 P3` or MCP
  `id: "P1,P3"`, optional `json`), `find` (`query`, `tags`, `verdicts`, `include_archived`,
  `json`).
- `sync` / `sim sync` re-renders the static managed pointer blocks into configured `sync_targets`
  (useful after editing `.sim/config.json` or adding a new sync target) and reports size warnings.

## /sim check — tools must have skills

Every reusable script in `tools_dir` needs `<skills_dir>/<name>/SKILL.md` with `name`
(matching `<name>`, the file name without extension) and `description` frontmatter.

```bash
sim check-tools [--strict] [--json]           # or MCP action: "check_tools" (strict, json)
sim check-tools --staged [--strict] [--json]  # check only staged files under tools_dir (ignores unstaged WIP)
sim install-git-hook                          # or MCP action: "install_git_hook"
```

Before writing a new helper script, check your available skills and `tools_dir` first; reuse or
extend an existing tool instead of rebuilding it.

### Defer `SKILL.md` writes to preserve prompt caching

Avoid creating or editing `<skills_dir>/<name>/SKILL.md` mid-iteration while developing scripts
in `tools_dir`. On harnesses that hot-reload skills, changing skill frontmatter (`name` or
`description`) can invalidate the LLM prefix cache:
- **Single-agent or isolated-worktree worker:** Iterate on `tools/<name>` first, then write or
  update `<skills_dir>/<name>/SKILL.md` once right before committing or finishing (the staged
  `pre-commit` hook ensures nothing is forgotten).
- **Shared-workspace multi-agent runs:** Workers leave `<skills_dir>/<name>/SKILL.md` untouched
  during active waves. The orchestrator runs `check_tools` and writes or updates `SKILL.md` at
  the wave boundary right before spawning the next wave of agents, so active workers keep warm
  caches, only the orchestrator absorbs one prefix miss, and next-wave agents boot with the skill
  already in their initial prefix.
