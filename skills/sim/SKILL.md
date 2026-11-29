---
name: sim
description: Self-Improvement Memory (SIM) ledger of evaluated attempts plus tools/ -> SKILL.md enforcement. In any project with a .sim/ directory, pull the SIM briefing at the start of every task and after context compaction — prefer calling the native `sim` MCP tool (`action: "summary"`, passing workspace `cwd`) when available, or run `sim summary`. Use for /sim init, /sim onboard (canonicalize existing repos), /sim log (record tested attempts), /sim check (verify tools have SKILL.md), and before retrying an approach or building a helper script.
---

# /sim — evaluated SIM ledger & tool-skill gate

`sim-harness` keeps a per-project ledger of **evaluated** attempts (`.sim/ledger.json`) and
syncs a 100% static pull pointer by default (`push_max_chars: 0`, so ledger writes never edit
instruction files or invalidate the LLM prompt cache) — or an opt-in size-capped snapshot —
into the managed `<!-- SIM:START --> ... <!-- SIM:END -->` block of your configured instruction
files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, and/or `.agents/rules/`). Only log attempts that
were actually tested.

## Start of every task: pull the SIM briefing

Before you start work in a project that has `.sim/` (and again after context compaction), pull
the current briefing:
- **Preferred (MCP tool):** Call `sim` with `{"action": "summary", "cwd": "<workspace-root>"}`
  (optionally `"focus": ["P1"]` or `"tags": ["area"]`).
- **CLI fallback:** Run `sim summary` (or `node <plugin-root>/dist/cli.js summary`).

Under the default `push_max_chars: 0`, the synced instruction-file block is a static pointer only
(keeping the LLM input prompt cache warm); even with opt-in snapshots (`--push-max-chars 6000`),
coding-agent harnesses commonly truncate per-file instructions beyond 24 KB (24,000 bytes) or
demote always-on files beyond ~20k aggregate tokens to file pointers.

## Native `sim` MCP tool vs. CLI

**Prefer the `sim` MCP tool when available:**
- Single compact tool `sim` supporting 12 actions: `init`, `summary`, `log`, `show`, `find`,
  `archive`, `unarchive`, `merge`, `import`, `check_tools`, `install_git_hook`, `sync`.
- Always pass the target project root in `cwd` (an MCP server's own process cwd is usually the
  plugin directory, not the user's workspace).

**CLI surface (humans, Git `pre-commit`, or harnesses without MCP):**
- Use `sim <command>` if `sim` is on `PATH` (via `pnpm add -g` / `pnpm link --global`).
- Otherwise run the bundled CLI directly at `node ../../dist/cli.js <command>` resolved relative
  to this `SKILL.md` file (i.e. `node <plugin-root>/dist/cli.js <command>`)—no separate global
  CLI install is required after `agy plugin install` or `dsh plugin add`.
- Commands walk up to the nearest `.sim/config.json`; pass `-C <dir>` to be explicit.
- Both MCP and CLI share `.sim/.lock` automatically so parallel agents never clobber `next_id`,
  `ledger.json`, or synced instruction files.

## /sim init — tailor to this project

Ask the user these 4 brief questions (offer the defaults), then call `sim` with `action: "init"`,
`cwd: "<workspace-root>"`, and optional `config: { ... }` (or run `sim init`):

1. **Optional metadata fields** to tag problems with (e.g. `repro`, `issue`, `metric`,
   `reference`). Default: none → omit `meta_fields`.
2. **Tools & skills convention**: `tools_dir` (default `"tools"`, `""` disables), `skills_dir`
   (default `".agents/skills"`), `tool_gate_mode` (`"enforce"` | `"warn"` | `"off"`), and whether
   to install the staged Git `pre-commit` hook (`action: "install_git_hook"` / `sim install-git-hook`).
3. **Summary & auto-sync**: `summary_budget_chars` (default `16000`, ~4k tokens before
   Push-Index + Pull-Detail compression kicks in), `push_max_chars` (default `0` = 100% static
   pull pointer so writes never edit instruction files or bust the LLM prompt cache; opt into
   pushed snapshots with e.g. `push_max_chars: 6000`), `auto_sync` (default `true`; a no-op once
   initialized under default `push_max_chars: 0`).
4. **VCS & sync targets**: `vcs_mode` (`"tracked"` commits `.sim/`, default; `"local"` uses
   `.git/info/exclude`, never `.gitignore`); `sync_targets` such as `["AGENTS.md:fenced"]`
   (default), `"CLAUDE.md:fenced"`, `"GEMINI.md:fenced"`, or
   `".agents/rules/sim-harness.md:standalone"`. Avoid duplicating the same block across multiple
   always-on files read by the same harness so you stay well within ~20k aggregate tokens.

MCP example (`config` keys: `project_name`, `meta_fields`, `tools_dir`, `skills_dir`,
`tool_gate_mode`, `summary_budget_chars`, `push_max_chars`, `auto_sync`, `vcs_mode`,
`sync_targets`, `force`):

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
    "push_max_chars": 0,
    "auto_sync": true,
    "vcs_mode": "tracked",
    "sync_targets": ["AGENTS.md:fenced"]
  }
}
```

CLI equivalent:

```bash
sim init --meta-fields repro --tools-dir tools --skills-dir .agents/skills \
  --tool-gate-mode enforce --summary-budget-chars 16000 --push-max-chars 0 --auto-sync \
  --vcs-mode tracked --sync-target AGENTS.md:fenced
sim install-git-hook   # optional: idempotently adds staged tool-skill check to .git/hooks/pre-commit
```

Re-running `init` reconfigures (only passed options change); the ledger is never overwritten.
`init`, `sync`, and writes warn when a sync target exceeds 24 KB (24,000 bytes) or aggregate
always-on instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.agents/rules/*.md`)
exceed ~20k tokens.

## /sim onboard — canonicalize an existing project

Use `/sim onboard` when adopting `sim-harness` in a repository that already has experiment
history, debugging notes, or helper scripts. Follow these 5 steps in order:

1. **Initialize if needed:** If `.sim/config.json` does not exist yet, run `/sim init` first.
2. **Mine existing sources (read-only first):**
   - Inspect recent/relevant git history (`git log --stat`, revert commits, PR/commit messages
     describing failed attempts or regressions).
   - Scan project notes, docs, ADRs, issue/debug logs, and existing instruction files
     (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `docs/`) for already-tested hypotheses, dead ends,
     and fixes.
   - Inventory scripts and helper tools across `tools/`, `scripts/`, `bin/`, or scattered root
     directories, noting overlapping/duplicate scripts and missing `<skills_dir>/<name>/SKILL.md`
     files.
3. **Present a reviewable plan to the user (do NOT bulk-mutate before approval):**
   - Draft a reviewable `batch.json` containing only **evaluated** problems/attempts (never
     untested TODOs):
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
   - Show the user: (a) the proposed problems/attempts summary from `--dry-run`, and
     (b) a **duplicate-tool & consolidation report** listing surviving tools to keep in
     `tools_dir`, redundant scripts to merge/delete, and missing `SKILL.md` files to create.
4. **Import atomically after user approval:**
   Call `sim` (`action: "import"`, `batch`, optional `archive_resolved: true`) or run
   `sim import batch.json [--archive-resolved]`.
5. **Document surviving tools & enable the pre-commit gate:**
   - Consolidate any approved duplicate scripts into `tools_dir`.
   - Generate `<skills_dir>/<name>/SKILL.md` (with `name` and `description` frontmatter) for
     every surviving tool that lacks one.
   - Verify with `sim` (`action: "check_tools"`) / `sim check-tools`, run `install_git_hook` if
     desired, and remove any temporary `batch.json`.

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
- `reverted` ergonomics: `falsified` defaults `reverted: true` (pass `reverted: false` /
  `--no-reverted` when a diagnostic change or test was intentionally kept); `partial`, `fixed`,
  and `regressed` default `reverted: false` (pass `reverted: true` / `--reverted` to opt in).
- Use `id` / `--id P#` for an existing problem (aliases are followed); `name` / `--name` reuses
  an existing problem whose normalized name matches.
- `harness` and `model` are strictly optional audit tags (omitted from compact briefings, shown
  in `show`; default from `$SIM_HARNESS` / `$SIM_MODEL`).
- Archiving: `archive` / `sim archive P#` hides a problem from default briefings; `unarchive` /
  `sim unarchive P#` restores it. Logging against an archived problem fails with a hint unless
  `reopen: true` / `--reopen` is passed.
- Deduplicate problems: `merge` / `sim merge <src> <dst>`.
- Reading: `summary` (`focus`, `tags`), `show`, `find` (`query`, `tags`, `verdicts`,
  `include_archived`).
- `sync` / `sim sync` re-renders managed blocks (static no-op after `init` under default
  `push_max_chars: 0`; refreshes snapshots when `push_max_chars > 0`).

## /sim check — tools must have skills

Every reusable script in `tools_dir` needs `<skills_dir>/<name>/SKILL.md` with `name`
(matching `<name>`, the file name without extension) and `description` frontmatter.

```bash
sim check-tools             # or MCP action: "check_tools"
sim check-tools --staged    # check only staged files under tools_dir (ignores unstaged WIP)
sim install-git-hook        # or MCP action: "install_git_hook"
```

Before writing a new helper script, check **Registered Tools** in the SIM briefing; reuse or
extend an existing tool instead of rebuilding it.
