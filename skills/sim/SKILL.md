---
name: sim
description: Self-Improvement Memory (SIM) ledger of evaluated attempts and tool-skill gate. In any project with a .sim/ directory, automatically pull the SIM briefing (`sim` MCP `action: "summary"` passing workspace `cwd`, or `sim summary`) at the start of every task and after context compaction, check prior attempts before retrying, log evaluated outcomes, and keep helper scripts documented. Use `/sim` to inspect a repository and propose a SIM setup plan for user approval before writing anything.
---

# /sim — Self-Improvement Memory & Project Onboarding

`sim-harness` exists so the **agent** does not lose track of a project across sessions, compactions,
or parallel workers—not as a command suite for users to drive manually. It keeps a per-project ledger
of **evaluated** attempts (`.sim/ledger.json`) and writes a static pull-pointer block into the managed
`<!-- SIM:START --> ... <!-- SIM:END -->` section of configured instruction files (`AGENTS.md`,
`CLAUDE.md`, `GEMINI.md`), so ledger writes never edit instruction files or invalidate the LLM prompt
cache. Only log attempts that were actually tested.

## /sim — Project Onboarding (User-Invoked)

When the user invokes `/sim`, inspect the repository first and propose a clear setup plan for user
approval before changing any files.
- Talk to the user in plain language—do not ask upfront config-jargon questions (avoid naming internal
  config keys like `sync_targets`, `tool_gate_mode`, `vcs_mode`, or `summary_budget_chars` to the user)
  or ask them to memorize commands.
- Do **not** write files, install hooks, or import entries until the user approves the plan.

### 1. Inspect the repository (read-only)

- **Setup & existing state:** Check instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`), `.git/`
  and `.git/hooks/pre-commit`, and whether `.sim/` already exists (if so, inspect its current config
  and ledger).
- **Past attempts in history & docs:** On non-empty repos, check git history (`git log --stat`, reverts,
  regressions, multi-commit bug fixes) and project docs/notes/ADRs/debug logs for already-tested
  hypotheses, dead ends, and fixes.
- **Helper scripts & duplicates:** Inventory scripts across `tools/`, `scripts/`, `bin/`, or scattered
  directories, noting duplicates and scripts missing `<skills_dir>/<name>/SKILL.md`.

### 2. Propose a setup plan and wait for approval

Be direct and decisive—recommend the best fit for what you observed instead of hedging every line with
menus of alternatives, and omit sections that do not apply:
- **Empty or brand-new repo (no history, no scripts):** Keep the proposal to 2–3 plain sentences
  stating the exact setup you will create (e.g., `.sim/`, the reminder block in `AGENTS.md`, and the
  staged Git `pre-commit` check if `.git/` exists) and ask for a quick go-ahead. Do not list empty
  sections or explain unused options.
- **Existing repo (with history, notes, or scripts):** Present a concise plan covering only what
  applies:
  - **Setup:** Which instruction file will hold the static SIM reminder (default `AGENTS.md`, avoiding
    duplicates across files read by the same harness), whether `.sim/` will be committed with the repo
    or kept local, and whether to enable the script check and staged Git `pre-commit` hook.
  - **Helper scripts (if any):** Duplicate scripts to consolidate/remove and missing `SKILL.md` docs
    to create.
  - **Past attempts to import (if any):** Tested dead ends and fixes found in git history or notes
    (never untested TODOs), whether already-fixed items will start archived, and validated counts via
    `dry_run: true` (`sim import ... --dry-run`) when `.sim/` already exists.

If `.sim/` already exists and the user added a specific request after `/sim`, address it or propose an
audit/refresh plan for approval. Stop and wait for user approval before writing anything.

### 3. Execute the approved plan

After user approval (incorporating any requested edits):
1. Initialize or update `.sim/` via `sim` (`action: "init"`, `cwd: "<workspace-root>"`, `config: { ... }`)
   or `sim init`, plus `install_git_hook` / `sim install-git-hook` if approved:
   ```json
   {
     "action": "init",
     "cwd": "<workspace-root>",
     "config": {
       "tools_dir": "tools",
       "skills_dir": ".agents/skills",
       "tool_gate_mode": "enforce",
       "summary_budget_chars": 16000,
       "vcs_mode": "tracked",
       "sync_targets": ["AGENTS.md"]
     }
   }
   ```
   (`config` keys: `project_name`, `tools_dir`, `skills_dir`, `tool_gate_mode`,
   `summary_budget_chars`, `vcs_mode`, `sync_targets`, `force`.)
2. If past attempts were approved: dry-run validate via `sim` (`action: "import"`, `batch`,
   `dry_run: true`) / `sim import batch.json --dry-run [--archive-resolved]`, then import atomically
   (`action: "import"`, optional `archive_resolved: true`) and remove any temporary `batch.json`:
   ```json
   {
     "problems": [
       {
         "name": "Concise problem title",
         "tags": ["area"],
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
3. Consolidate approved duplicate scripts into `tools_dir`, write `<skills_dir>/<name>/SKILL.md`
   (with `name` and `description` frontmatter) for every surviving tool that lacks one, and verify with
   `sim` (`action: "check_tools"`) / `sim check-tools`.

## Automatic Agent Workflow (Day-to-Day)

Once `.sim/` exists, maintain SIM automatically without asking the user to run subcommands:

### Start of every task & after compaction: pull the briefing
1. Call `sim` with `{"action": "summary", "cwd": "<workspace-root>"}` (or `sim summary` /
   `node <plugin-root>/dist/cli.js summary`), optionally filtering with `tags` or setting `budget`.
2. When visible problems fit within `summary_budget_chars` (default `16000`), `summary` renders every
   problem in full. When over `budget`, `summary` renders a 1-line index of all visible problems so you
   can inspect relevant entries in one call (`action: "show"` with `"id": "P1,P3"` or `sim show P1 P3`)
   or narrow with `tags` / `find`.
3. **Never repeat a `falsified` attempt without new contradicting evidence.**

### Recording evaluated attempts
After testing a hypothesis or fix, record the outcome concisely (1–2 sentences per field; put raw logs
or diffs in `evidence` paths):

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
  "tags": ["db", "concurrency"]
}
```

CLI equivalent:

```bash
sim log --name "Connection pool deadlocks under concurrent reconnects" \
  --what "Replaced mutex with RWLock in src/db/pool.ts suspecting reader contention" \
  --observed "Still deadlocks under 20 concurrent workers; lock upgrade stalls" \
  --verdict falsified --files src/db/pool.ts \
  --evidence logs/p1_a1_trace.txt --tags db concurrency
```

- Required fields: `what`, `observed`, `verdict` (`falsified` | `partial` | `fixed` | `regressed`).
  `predicted` is optional.
- `reverted` defaults: `falsified` defaults to `reverted: true` (`reverted: false` / `--no-reverted`
  when a diagnostic change or test was intentionally kept); `partial`, `fixed`, and `regressed`
  default `reverted: false` (`reverted: true` / `--reverted` to opt in).
- Target existing problems with `id` / `--id P#` (aliases are followed) or matching `name`.
- Optional `harness` / `model` audit tags default from `$SIM_HARNESS` / `$SIM_MODEL`.
- Use `archive` / `unarchive`, `merge`, `sync`, and `reopen: true` / `--reopen` when logging against an
  archived problem.

### Helper scripts & `SKILL.md` enforcement (preserving prompt cache)
Before building a new helper script, check your available skills and `tools_dir` first; reuse or
extend an existing script instead of rebuilding it. Every reusable script in `tools_dir` needs
`<skills_dir>/<name>/SKILL.md` with `name` (matching `<name>`) and `description` frontmatter:

```bash
sim check-tools [--strict] [--json]           # or MCP action: "check_tools" (strict, json)
sim check-tools --staged [--strict] [--json]  # check only staged files under tools_dir (ignores unstaged WIP)
sim install-git-hook                          # or MCP action: "install_git_hook"
```

Avoid creating or editing `<skills_dir>/<name>/SKILL.md` mid-iteration while developing scripts in
`tools_dir`, because changing skill frontmatter on hot-reloading harnesses invalidates the LLM
prefix cache:
- **Single-agent or isolated-worktree worker:** Iterate on `tools/<name>` first, then write or update
  `<skills_dir>/<name>/SKILL.md` once right before committing or finishing (the staged `pre-commit`
  hook ensures nothing is forgotten).
- **Shared-workspace multi-agent runs:** Workers leave `<skills_dir>/<name>/SKILL.md` untouched during
  active waves. The orchestrator runs `check_tools` and updates `SKILL.md` at the wave boundary right
  before spawning the next wave of agents, so active workers keep warm caches, only the orchestrator
  absorbs one prefix miss, and next-wave agents boot with the skill in their initial prefix.

## Tool & CLI Reference (For the Agent)

- **Prefer the `sim` MCP tool** (or native `sim` tool in DSH): 12 actions (`init`, `summary`, `log`,
  `show`, `find`, `archive`, `unarchive`, `merge`, `import`, `check_tools`, `install_git_hook`, `sync`).
  Pass `cwd` explicitly on MCP calls (in DSH it defaults to the active session workspace).
- **CLI fallback:** `sim <command>` if installed globally, otherwise `node ../../dist/cli.js <command>`
  resolved relative to this `SKILL.md` (`node <plugin-root>/dist/cli.js <command>`). Commands walk up to
  `.sim/config.json` (or pass `-C <dir>`). Both MCP and CLI coordinate via `.sim/.lock`.
