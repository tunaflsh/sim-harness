---
name: sim
description: Self-Improvement Memory (SIM) ledger of evaluated attempts and tool-skill gate. In any project with a .sim/ directory, automatically pull the SIM briefing (`sim` MCP `action: "summary"` passing workspace `cwd`, or `sim summary`) at the start of every task and after context compaction, check prior attempts before retrying, log evaluated outcomes, and keep helper scripts documented. Use `/sim` to run an extensive, inspect-first project onboarding and planning stage requiring explicit user approval before writing anything.
---

# /sim — Self-Improvement Memory & Project Onboarding

`sim-harness` exists so the **agent** does not lose track of a project across sessions, compactions,
or parallel workers—not as a command suite for humans to memorize. It keeps a per-project ledger of
**evaluated** attempts (`.sim/ledger.json`) and writes a static pull-pointer block into the managed
`<!-- SIM:START --> ... <!-- SIM:END -->` section of configured instruction files (`AGENTS.md`,
`CLAUDE.md`, `GEMINI.md`), so ledger writes never edit instruction files or invalidate the LLM prompt
cache. Only log attempts that were actually tested.

## /sim — Project Onboarding (User-Invoked)

When the user invokes `/sim`, run an extensive, inspect-first onboarding and planning stage.
- **Keep user communication in plain English.** Do not expose internal config jargon (like `sync_targets`,
  `tool_gate_mode`, `vcs_mode`, `summary_budget_chars`) or ask the user to memorize CLI flags or
  subcommands—explain choices in plain workflow terms.
- **Do NOT start with an upfront configuration questionnaire or write any files before explicit user approval.**

Follow these 3 stages in order:

### 1. Deep read-only inspection (no writes yet)

Scan the workspace thoroughly (read-only) before proposing anything:
- **Setup, hooks, and existing SIM state:** Check existing instruction files (`AGENTS.md`, `CLAUDE.md`,
  `GEMINI.md`), `.git/` and any existing `.git/hooks/pre-commit`, and whether `.sim/` already exists
  (if `.sim/` exists, inspect its current config and ledger to audit what is already set up).
- **Prior experiment history:** On non-empty repos, mine git history (`git log --stat`, revert commits,
  regressions, multi-commit bug fixes, commit/PR descriptions explaining failed attempts) and scan docs,
  ADRs, notes, issue/debug logs, and existing instruction files for already-tested hypotheses, dead
  ends, and fixes.
- **Helper scripts & duplicates:** Inventory scripts across `tools/`, `scripts/`, `bin/`, or scattered
  directories, identifying overlapping/duplicate scripts and missing `<skills_dir>/<name>/SKILL.md` files.
- **Project context patterns:** Look for recurring problem dimensions in this codebase where free-form
  `key=value` context pairs (`meta`) would help future agents quickly match or reproduce issues (for
  example a reproduction command, benchmark metric, subsystem owner, or issue link).

### 2. Present a thorough plain-English onboarding plan and wait for approval

Present one structured, plain-English onboarding plan tailored to what you found, and **explicitly wait
for user approval before creating or modifying any files**:
- **Where agent instructions live & repo tracking:** Which instruction file(s) should carry the short
  static SIM reminder (default `AGENTS.md`, or detected `CLAUDE.md` / `GEMINI.md` without duplicating
  across files read by the same harness), and whether `.sim/` should be committed with the repo (so the
  whole team and future sessions share it) or kept local on this machine only.
- **Helper scripts & pre-commit guard:** Which script directory convention fits the repo, which redundant
  or duplicate scripts should be consolidated or removed, which missing `SKILL.md` guides should be
  created, and whether to add the staged Git `pre-commit` check so new committed scripts stay documented
  (or disable the script check if the repo does not use helper scripts).
- **Free-form context pairs (`meta`) to standardize during onboarding:** Any recurring `key=value` pairs
  worth attaching to problems in this repo—explained in plain English (what each captures and why it
  helps)—which agents can still extend freely as needed.
- **Candidate historical problems & evaluated attempts to seed:** A clear summary of past problems,
  dead ends, and fixes uncovered in git history/docs, along with a prepared `batch.json` payload
  containing **only evaluated attempts** (never untested TODOs) and a note on whether already-resolved
  issues should start archived so day-to-day briefings stay focused on open work. When `.sim/` already
  exists or candidate entries are drafted, validate via `dry_run: true` (`sim import ... --dry-run`)
  during review so counts and warnings are concrete before approval.

On a brand-new empty repo with no prior history or scripts, keep the plan brief. If `.sim/` already
exists and the user followed `/sim` with a specific request, address that request or present an
audit/refresh plan for approval. Stop here and ask for approval before making any edits.

### 3. Execute the approved plan

Once the user approves (applying any requested adjustments):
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
2. If historical problems/attempts were approved: dry-run validate via `sim` (`action: "import"`,
   `batch`, `dry_run: true`) / `sim import batch.json --dry-run [--archive-resolved]`, then import
   atomically (`action: "import"` with `batch`, approved `meta` pairs, and optional
   `archive_resolved: true`), removing any temporary `batch.json`:
   ```json
   {
     "problems": [
       {
         "name": "Concise problem title",
         "tags": ["area"],
         "meta": { "repro": "pnpm test -- pool" },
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

Once a project has `.sim/`, the agent maintains SIM automatically across tasks without requiring manual
user subcommands:

### Start of every task & after compaction: pull the SIM briefing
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
  "tags": ["db", "concurrency"],
  "meta": { "repro": "pnpm test -- pool" }
}
```

CLI equivalent:

```bash
sim log --name "Connection pool deadlocks under concurrent reconnects" \
  --what "Replaced mutex with RWLock in src/db/pool.ts suspecting reader contention" \
  --observed "Still deadlocks under 20 concurrent workers; lock upgrade stalls" \
  --verdict falsified --files src/db/pool.ts \
  --evidence logs/p1_a1_trace.txt --tags db concurrency --meta repro="pnpm test -- pool"
```

- Required fields: `what`, `observed`, `verdict` (`falsified` | `partial` | `fixed` | `regressed`).
  `predicted` is optional.
- `reverted` defaults: `falsified` defaults to `reverted: true` (`reverted: false` / `--no-reverted`
  when a diagnostic change or test was intentionally kept); `partial`, `fixed`, and `regressed`
  default `reverted: false` (`reverted: true` / `--reverted` to opt in).
- Target existing problems with `id` / `--id P#` (aliases are followed) or matching `name`.
- Attach free-form context pairs via `meta` (`{ key: value }` / `--meta key=value`), plus optional
  `harness` / `model` audit tags (defaults from `$SIM_HARNESS` / `$SIM_MODEL`).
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
