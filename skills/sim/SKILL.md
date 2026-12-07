---
name: sim
description: Self-Improvement Memory (SIM) ledger of evaluated attempts plus tools/ -> SKILL.md enforcement. In any project with a .sim/ directory, pull the SIM briefing at the start of every task and after context compaction — prefer calling the native `sim` MCP tool (`action: "summary"`, passing workspace `cwd`) when available, or run `sim summary`. Use for /sim init (inspect-first project setup & onboarding), /sim log (record tested attempts), /sim check (verify tools have SKILL.md), and before retrying an approach or building a helper script.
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

## /sim init — inspect-first setup and onboarding

Use `/sim init` both for fresh projects and when adopting `sim-harness` in an existing repository.
**Do NOT start with an upfront configuration questionnaire or write any files before user approval.**
Follow these 3 steps in order:

### 1. Inspect the repository first (read-only)

Scan the workspace (read-only) to understand both setup conventions and prior history:
- **Setup & tooling surface:** Check existing instruction files (`AGENTS.md`, `CLAUDE.md`,
  `GEMINI.md`), `.git/` and any existing `.git/hooks/pre-commit`, script directories (`tools/`,
  `scripts/`, `bin/`), existing `.agents/skills/`, and whether `.sim/` already exists.
- **Prior experiment history:** On non-empty repos, check relevant git history (`git log --stat`,
  revert commits, regressions, PR/commit messages describing failed attempts) and scan project
  notes, docs, ADRs, issue/debug logs, and instruction files for already-tested hypotheses, dead
  ends, and fixes.
- **Helper scripts & duplicates:** Inventory scripts across `tools/`, `scripts/`, `bin/`, or
  scattered root directories, noting overlapping/duplicate scripts and missing
  `<skills_dir>/<name>/SKILL.md` files.

### 2. Present a tailored setup & onboarding plan for review

Present one clear, plain-English plan based on what you found (**do NOT mutate before approval**):
- **Setup recommendations tailored to this repo:**
  - Which instruction file(s) should receive the static SIM pointer (default `AGENTS.md`, or
    detected `CLAUDE.md` / `GEMINI.md`; avoid duplicating across multiple files read by the same
    harness so aggregate instructions stay well under ~20k tokens).
  - Whether to enable the helper-script check (`tools/` + `.agents/skills` + `"enforce"` + optional
    staged Git `pre-commit` hook via `install_git_hook`, adapted to any detected script directory
    or disabled if the repo uses no helper scripts).
  - Whether to commit `.sim/` with the repo (`"tracked"`, default) or keep it local via
    `.git/info/exclude` (`"local"`), plus the briefing budget (`16000` chars default before switching
    to a 1-line index).
- **Onboarding findings (when prior history or undocumented/duplicate scripts exist):**
  - Draft a reviewable `batch.json` containing only **evaluated** problems/attempts (never untested
    TODOs):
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
  - When a ledger already exists or once you validate candidate entries, dry-run validate via
    `sim` (`action: "import"`, `batch`, `dry_run: true`) or
    `sim import batch.json --dry-run [--archive-resolved]`.
  - Include a **duplicate/undocumented-tool report** listing surviving tools to keep in
    `tools_dir`, redundant scripts to consolidate/remove, and missing `<skills_dir>/<name>/SKILL.md`
    files to create.

On a fresh/empty repo with no history or helper scripts to onboard, keep the plan brief (just the
proposed setup defaults).

### 3. Execute the approved plan

After user approval (incorporating any adjustments requested):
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
   `summary_budget_chars`, `vcs_mode`, `sync_targets`, `force`. CLI equivalent:
   `sim init --tools-dir tools --skills-dir .agents/skills --tool-gate-mode enforce --summary-budget-chars 16000 --vcs-mode tracked --sync-target AGENTS.md`.)
   Re-running `init` updates only passed options and never overwrites an existing ledger; `init`
   also warns if a sync target exceeds 24 KB, aggregate instruction files exceed ~20k tokens, or
   `tools_dir` contains undocumented scripts.
2. If onboarding problems were approved: dry-run validate via `action: "import"` (`dry_run: true`)
   then import atomically via `sim` (`action: "import"`, `batch`, optional `archive_resolved: true`)
   or `sim import batch.json [--archive-resolved]`, removing any temporary `batch.json`.
3. Consolidate approved duplicate scripts into `tools_dir`, create `<skills_dir>/<name>/SKILL.md`
   (with `name` and `description` frontmatter) for every surviving tool that lacks one, and verify
   with `sim` (`action: "check_tools"`) / `sim check-tools`.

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
