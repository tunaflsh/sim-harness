# `sim-harness` Architecture & Design

> **Inspired by:** Self-Improvement Memory (SIM) from Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026) — distilled for **human-in-the-loop**, multi-session, and multi-agent engineering across coding-agent harnesses.

## 1. Purpose & Design Philosophy

Long-running engineering projects fail in two recurring ways across sessions and parallel agents:
1. **Repeating falsified attempts & regressing past fixes:** Chronological Git history quickly grows too large to navigate, and fresh agents rarely pull history before retrying dead ends.
2. **Rebuilding duplicate helper tools:** Agents write ad-hoc inspection, capture, or diff scripts without documenting them as discoverable skills, so later agents rebuild the same tools.

`sim-harness` solves both with **zero runtime dependencies and minimal surface area**:
- **Experiment log (observed outcomes only):** Entries record the observed outcome of a tested attempt (`what`, `observed`, `verdict`: `falsified | partial | fixed | regressed`, optional `predicted`) grouped by problem, specifically to prevent **repetition** and **regression**. `falsified` attempts default to `reverted: true` (with `--no-reverted` / `reverted: false` opt-out); other verdicts default to `reverted: false` (with `--reverted` opt-in).
- **Focused 10-tool agent surface + 11-command CLI:** `src/mcp.ts` (`dist/mcp.js`) implements a zero-dependency JSON-RPC 2.0 stdio MCP server exposing 10 focused tools with narrow typed schemas (`additionalProperties: false`): 3 read-only (`summary`, `find`, `check_tools`), 1 proposer write (`queue`), and 6 coordinator/selector writes (`promote`, `propose`, `select`, `archive`, `consolidate`, `init`), each requiring `cwd`. In DSH/Cordis, `src/index.ts` registers all 3 bundled skills (`skills/<dir>/SKILL.md`: `/sim`, `/sim-propose`, and `/sim-select`, via `ctx.skills.registerProvider`) and all 10 native tools prefixed as `sim_<name>` (`ctx.tools.register`, where `cwd` is optional and defaults to the active session workspace via `ctx.get("workingDirectory")`, and `isConcurrencySafe` is statically `true` for the 3 read-only tools). The `sim` CLI (`src/cli.ts`) exposes all 10 commands plus CLI-only `sim stats` for local usage and ledger-relevance analytics.
- **Explicit archiving (`archived: boolean`):** Problems stay visible with their verdict counts (`2 falsified, 1 fixed`) until explicitly archived via `archive` (restored via `archive` with `archived: false` / `--unarchive`). Promoting against an archived problem fails with a clear hint pointing to `archive` (or `superseded_by`).
- **Cache-friendly pull-first briefing (`summary`) + static pointer in instruction files:** `summary` prints the SIM briefing of accepted entries headed by 7 concise usage rules adapted from Appendix D.2 of arXiv:2611.18856 (pending `Q#` entries are hidden by default so workers never see unaccepted items; coordinators pass `include_queue: true` / `--include-queue`). Always-on instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) receive only a short static fenced pointer block (`<!-- SIM:START --> ... <!-- SIM:END -->`) written on `init`—avoiding instruction duplication while keeping instruction files unchanged during ledger updates (§6.1).
- **Budget-aware full or 1-line index (`summary_budget_chars: 16000`):** Small and medium ledgers (~10–15 problems, ~4k tokens) render in full; when the full briefing exceeds `summary_budget_chars`, `summary` renders every visible problem as a 1-line index entry (`-> sim find --id P#`) so agents can pull one or more full histories in a single `find` (`id: "P1,P2"`) call or filter by `tags` / `query`.
- **Multi-agent file locking & primary-worktree resolution:** All mutating operations across MCP, DSH, and CLI coordinate through `.sim/.lock` (with jittered retry, timeout, and race-safe stale-lock recovery) so parallel swarm/agent workers cannot clobber `next_id`, `ledger.json`, `queue.json`, or synced instruction files. When invoked from a linked Git worktree, ledger and queue operations (`summary`, `find`, `queue`, `promote`, `archive`, `consolidate`) automatically resolve to the primary worktree's `.sim/` (leaving any tracked `.sim/` copies inside linked worktrees untouched and allowing `local` mode to work seamlessly from linked worktrees), while `check_tools` and skill promotion inspect the calling worktree's `tools/` and `.sim/skill-drafts/` using the primary worktree's `.sim/config.json`. Running `init` inside a linked worktree is rejected with a hint pointing to the primary worktree.
- **Strict proposer queue & coordinator selector (`queue` → `promote`):** All new attempts enter via `queue` (`Q#` in `.sim/queue.json`), with optional `observed`/`verdict` so changes awaiting delayed feedback can pre-register `what` + `predicted`, and tool or standalone capability skills are drafted in `.sim/skill-drafts/<name>.md`. Inside Git repositories, `queue` automatically captures read-only git provenance from the calling worktree (`worktree`, `branch`, `base_commit`, and `tip_commit` — auto-chaining `base_commit` from the latest pending `Q#` in the same worktree, clamping primary auto-ranges at SIM-only commits, verifying explicit `--base-commit` / `--tip-commit` / `--commits` hashes against Git, confirming `base_commit` is an ancestor of `tip_commit`, and rejecting merge commits in `base..tip` with linearization guidance). Pass `backfill: true` (`--backfill`) with `commits` on `queue` for historical or non-code entries with no live Git commit range. Workers never see `.sim/queue.json` in default `summary` and never write directly to `.sim/ledger.json` or `.agents/skills/`. The coordinator (or solo agent) reviews pending entries via `summary` (`include_queue: true`) and uses the single `promote` tool (`sim promote`) to accept or dismiss queued `Q#` entries and publish or dismiss finalized skill drafts in `<skills_dir>/<name>/SKILL.md`. `promote` deterministically manages Git state: accepting non-reverted entries cherry-picks unlanded `base_commit..tip_commit` commits onto the primary worktree (`git cherry-pick`), auto-captures landed primary commit SHAs into `commits[]`, and removes unshared linked worktrees/branches; dismissing (`dismiss: true`) or promoting `reverted: true` entries (such as `falsified`) drops unshared linked worktrees/branches without landing, or excises unpushed commits on primary (or shared worktree branches) via `git reset --hard <base>` (if at `HEAD`) / `git rebase --onto <base> <tip>` while automatically remapping later stacked `Q#` commit hashes. When dropping commits already pushed to `@{upstream}`, `promote` stops and instructs the agent to ask the user whether to re-run with `on_pushed: "revert"` (`--on-pushed revert`, non-rewriting `git revert --no-edit`) or `on_pushed: "rewrite"` (`--on-pushed rewrite`, reset/rebase requiring force-push). Any cherry-pick, rebase, or revert conflict saves conflict state on `Q#` (leaving `.sim/ledger.json` untouched) and reports the conflicted files; after resolving conflicts and staging with `git add`, calling `promote` with `continue: true` (`sim promote <Q#> --continue`) finishes Git continuation, linked worktree/branch cleanup, stacked `Q#` SHA remapping, and ledger/queue updates. Whenever `promote` (accept), `archive`, or `consolidate` writes `.sim/ledger.json` in `vcs_mode: "tracked"` inside a Git repo with `HEAD`, it automatically commits only `.sim/ledger.json` via `git -c commit.gpgsign=false commit --only`. Read-only `check_tools` surfaces missing skills for `tools_dir` scripts and manifest subprojects plus pending `standalone_drafts` in `.sim/skill-drafts/`. The optional staged Git `pre-commit` hook (`init` with `install_git_hook: true` / `sim init --install-git-hook`) inspects only staged files under `tools_dir` (using bundled `dist/cli.js` if `sim` is not on `PATH`), so unstaged WIP scripts never block unrelated commits. `init` also runs a read-only tool check and emits a non-fatal warning if existing tools lack valid `SKILL.md` docs.
- **Onboarding (`/sim`), parallel proposals (`/sim-propose`), & pull-by-Selector (`/sim-select`):** `skills/sim/SKILL.md` is the user-invoked onboarding runbook: inspect instruction files, scripts, skills, git history, and notes read-only first, review tool and experiment-log consolidation with the user, and write `.sim/`, `.agents/skills/`, and synced instruction files only after confirmation. `skills/sim-propose/SKILL.md` is the harness-agnostic parallel proposal runbook where the coordinator locks `goal` (plus optional `eval_cmd`, `baseline`, `setup_cmd`) upfront via `propose` (`prepare`), proposes options with full session context, dispatches parallel workers with runtime anti-recursion and symlinked-`node_modules` guards, and delegates evaluation to `/sim-select`. `skills/sim-select/SKILL.md` spawns a fresh Selector subagent (`agents/sim-selector.md` where supported) with a 1-line batch pointer; the Selector pulls `summary` and `propose` (`status`) directly without conversation history or prompt round trips, inspects diffs and `eval_cmd`, and calls `select` to promote one winner (or `dismiss_all: true`), record optional `falsified` entries, and automatically clean up all batch worktrees and branches.

---

## 2. Repository Layout

A single package layout installs directly across Antigravity, DSH/Cordis, pnpm/npm, and generic skill/MCP setups:

```text
sim-harness/
├── package.json              # npm/pnpm metadata, `sim` bin, zero runtime deps, DSH bundle manifest
├── plugin.json               # Antigravity plugin manifest
├── mcp_config.json           # Antigravity MCP server declaration ("mcp" -> ${PLUGIN_ROOT}/dist/mcp.js)
├── cordis.patch.yml          # DSH / Cordis bundle composition patch
├── tsconfig.json             # Compiles src/ -> dist/ (zero-dependency ESM + .d.ts)
├── tsconfig.test.json        # Compiles src/ & tests/ -> .test-dist/ for pnpm test
├── DESIGN.md                 # Architecture, schema, and tool/CLI reference
├── README.md                 # User-facing overview, install, and usage
├── skills/
│   ├── sim/
│   │   └── SKILL.md          # Open-standard /sim onboarding skill
│   ├── sim-propose/
│   │   └── SKILL.md          # Open-standard /sim-propose parallel proposal runbook
│   └── sim-select/
│       └── SKILL.md          # Open-standard /sim-select pull-by-Selector runbook
├── agents/
│   └── sim-selector.md       # Portable read-only slim-context Selector subagent
├── rules/
│   └── subagents.md          # Antigravity conditional rule for /teamwork, /boost, and define_subagent
├── src/                      # TypeScript source (Node.js 20+ built-ins only, 4-layer acyclic modules)
│   ├── core/                 # Layer 0: errors, utils, fs (atomicWrite/JSON), advisory lock, git & fenced helpers
│   ├── config.ts             # Layer 1: .sim/config.json schema, primary-worktree roots, advisory project lock
│   ├── queue.ts              # Layer 1: transient pending queue (.sim/queue.json) store, ops, and rendering
│   ├── proposals.ts          # Layer 1: transient proposal batch store (.sim/proposals.json)
│   ├── git/                  # Layer 1: queue provenance, worktree helpers, propose worktree lifecycle, cherry-pick/reset/rebase/continue promote
│   ├── ledger/               # Layer 1: evaluated-only ledger types, store, CRUD/consolidate/find, rendering
│   ├── tool-gate/            # Layer 1: tools_dir & manifest subproject discovery, frontmatter, standalone & tool skill drafts
│   ├── sync/                 # Layer 1: fenced sync & context warnings, VCS mode, pre-commit hook
│   ├── usage/                # Layer 1: append-only .sim/usage.jsonl telemetry, size-capped rotation, sim stats analytics
│   ├── app/                  # Layer 2: shared init, query, queue/promote, propose, and ledger-ops workflows
│   ├── cli/                  # Layer 3: argv parser, help text, interactive init, command handlers
│   ├── mcp/                  # Layer 3: tool schemas, arg validation, tool execution, stdio JSON-RPC server
│   ├── dsh.ts                # Layer 3: Cordis/DSH plugin apply() registering 3 bundled skills and 10 sim_* tools
│   ├── index.ts              # Public library facade + DSH entry point
│   ├── cli.ts                # `sim` CLI entry point (11 commands, #!/usr/bin/env node)
│   └── mcp.ts                # 10-tool stdio MCP server entry point (#!/usr/bin/env node)
├── dist/                     # Compiled zero-dependency ESM output (built by `prepare`)
├── tools/
│   └── e2e-run.mjs           # Reproducible agy/dsh mock E2E runner with token & USD cost tracking
├── .agents/skills/e2e-run/   # Skill doc for tools/e2e-run.mjs
└── tests/
    ├── helpers.ts
    ├── cli-helpers.ts
    ├── mcp-helpers.ts
    ├── ledger.test.ts
    ├── lock.test.ts
    ├── tool-gate.test.ts
    ├── sync.test.ts
    ├── cli-e2e.test.ts
    ├── cli-git.test.ts
    ├── mcp.test.ts
    ├── mcp-init.test.ts
    ├── mcp-git.test.ts
    ├── propose.test.ts
    ├── traceability.test.ts
    ├── usage.test.ts
    ├── e2e-run.test.ts
    ├── packaging.test.ts
    └── fixtures/
        └── toy_project/      # Minimal fixture for E2E CLI & MCP tests
```

### Antigravity Plugin Contract (`plugin.json` & `mcp_config.json`)
- `plugin.json` declares `name`, `displayName`, `description`, `version` (`"1.0.0"`), and `suggestedPrompts` (validated by `agy plugin validate .`).
- `mcp_config.json` declares the `"mcp"` stdio server invoking `node` on `${PLUGIN_ROOT}/dist/mcp.js`.

### Package & DSH/Cordis Contract (`package.json` & `cordis.patch.yml`)
- `"type": "module"`, `"bin": { "sim": "./dist/cli.js" }`, zero runtime `"dependencies"`, `"files": ["dist", "skills", "agents", "rules", "plugin.json", "mcp_config.json", "cordis.patch.yml", "README.md", "DESIGN.md"]`.
- `"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }` and `"exports"` exposing `"."`, `"./cordis.patch.yml"`, and `"./package.json"` so `dsh plugin add github:<owner>/sim-harness` and `pnpm add -g` work from the same package root.
- `src/index.ts` exports `inject = ["skills", "tools"]` and `apply(ctx)`, registering all 3 bundled skills (`/sim`, `/sim-propose`, and `/sim-select`) via `ctx.skills.registerProvider(...)` and all 10 native `sim_<name>` tools via `ctx.tools.register(...)` (resolving session workspace `cwd` via `ctx.get("workingDirectory")`).

---

## 3. Project Onboarding (`/sim`)

In agent sessions, `/sim` inspects instruction files, scripts, existing skills, build footprint, git history, and notes first, explains SIM in plain English, and leads a tailored setup & workflow design conversation before modifying anything. After confirmation, it runs `init` (including an optional tailored `queue_rule` or `tool_rule` and `install_git_hook: true` if confirmed), applies any confirmed host-local `git config sim.proposeDir` setting, records confirmed historical attempts via `queue` (`backfill: true`, with `commits` and optional `timestamp`) → `promote`, handles `consolidate`/`archive` if confirmed, drafts tool or standalone skills in `.sim/skill-drafts/<name>.md`, and publishes them via `promote` (`skills: true` or `skill: "<name>"`).

Under the hood, `init` / `sim init` accepts flat configuration options (also editable via `sim init -i` / CLI flags; re-running `init` preserves `.sim/ledger.json` and re-syncs instruction files):

1. **Tools & skills convention:**
   - `tools_dir` (default `"tools"`, or `""` to disable `tools_dir` coverage checks while keeping standalone `.sim/skill-drafts/` promotion enabled),
   - `skills_dir` (default `".agents/skills"`),
   - `tool_gate_mode`: `"enforce"`, `"warn"`, or `"off"`,
   - `tools_ignore`: optional filename glob patterns in `tools_dir` to skip during tool checks (`--tools-ignore GLOB` repeatable on CLI).
2. **Summary budget:**
   - `summary_budget_chars`: char budget (default `16000`, ~4k tokens) before `summary` switches from full entries to a 1-line index of all visible problems.
3. **VCS, sync targets & instruction rules:**
   - `vcs_mode`: `"tracked"` (commit `.sim/`, default) or `"local"` (adds `.sim/` to `.git/info/exclude`, leaving `.gitignore` untouched).
   - `sync_targets`: relative instruction file paths (`["AGENTS.md"]` default; also e.g. `"CLAUDE.md"`, `"GEMINI.md"`), each updated via fenced `<!-- SIM:START --> ... <!-- SIM:END -->` blocks.
   - `queue_rule`: optional custom text replacing SIM instruction 2 in synced instruction files (`--queue-rule TEXT` on CLI; empty string resets to default).
   - `tool_rule`: optional custom text replacing SIM instruction 3 in synced instruction files to match repo runtime tooling conventions (`--tool-rule TEXT` on CLI; empty string resets to default).

After syncing targets, `init` runs a read-only tool check and emits a non-fatal warning if `tools_dir` already contains undocumented scripts or manifest tool subprojects.

---

## 4. Target Project Files

```text
<project>/
├── .sim/
│   ├── config.json                  # Project-tailored settings
│   ├── ledger.json                  # Evaluated-only SIM ledger
│   ├── queue.json                   # Transient pending queue (Q#), excluded in .git/info/exclude
│   ├── proposals.json               # Transient active linked-worktree batches (B#), excluded in .git/info/exclude
│   ├── usage.jsonl                  # Local NDJSON telemetry for `sim stats`, excluded in .git/info/exclude
│   ├── worktrees/                   # Optional in-repo proposal worktrees, excluded in .git/info/exclude
│   ├── skill-drafts/<name>.md       # Scratchpad tool or standalone skill drafts pending promotion
│   └── .lock                        # Transient advisory lockfile, excluded in .git/info/exclude
├── AGENTS.md                        # Configured instruction file(s): AGENTS.md / CLAUDE.md / GEMINI.md
├── tools/                           # Optional CLI scripts and manifest tool subprojects
└── .agents/
    └── skills/<name>/SKILL.md       # Open-standard SKILL.md for promoted tool and standalone skills
```

---

## 5. SIM Ledger Schema (`.sim/ledger.json`)

Strictly stores **evaluated attempts** grouped by problem (`P#`), matching Appendix D of arXiv:2611.18856:

```json
{
  "version": 1,
  "next_id": 2,
  "problems": [
    {
      "id": "P1",
      "name": "Connection pool deadlocks under concurrent reconnects",
      "tags": ["db", "concurrency"],
      "updated_at": "2026-11-28T15:10:00Z",
      "attempts": [
        {
          "attempt": 1,
          "what": "Replaced mutex with RWLock in src/db/pool.ts suspecting reader contention",
          "predicted": "Concurrent reconnect storm completes without stalling",
          "observed": "Still deadlocks under 20 concurrent workers; lock upgrade stalls",
          "verdict": "falsified",
          "reverted": true,
          "files": ["src/db/pool.ts"],
          "evidence": ["logs/p1_a1_trace.txt"],
          "commits": ["a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2"],
          "timestamp": "2026-11-28T15:10:00Z"
        }
      ]
    }
  ]
}
```

Empty arrays (`tags`, `files`, `evidence`, `commits`) and default booleans (`archived: false`, `reverted: false`) are omitted on disk and hydrated on read.

### Ledger Invariants
1. **Strict `queue` → `promote` lifecycle:** Every new attempt enters via `queue` (`Q#` in `.sim/queue.json`) and enters `.sim/ledger.json` only when accepted via `promote` with an evaluated `observed` outcome and `verdict` (or via `consolidate` from existing evaluated problems).
2. **Explicit archiving (`archived: boolean`):** Non-archived problems remain visible with their verdict counts until archived via `archive` (restored via `archive` with `archived: false` / `--unarchive`) or superseded via `consolidate`. Promoting against an archived problem fails with a clear hint pointing to `archive` (or `superseded_by` when applicable).
3. **Concise by construction:** `what` (what was tried and why) and `observed` are required 1–2 sentence summaries on accepted attempts; `predicted` is optional (all soft-warn > 280 chars). Raw logs, diffs, and traces live as path pointers in `evidence[]`.
4. **`reverted` defaults:** `verdict === "falsified"` defaults to `reverted: true` (opt out via `reverted: false` / `--no-reverted`); `partial`, `fixed`, and `regressed` default to `reverted: false` (opt in via `reverted: true` / `--reverted`).
5. **Zero destructive operations & non-destructive `consolidate`:** Promoting a normalized duplicate name reuses the existing active `P#`. Because long-running projects experience goal drift and model swaps, `consolidate` lets the coordinator generalize multiple related problems (or re-scope a single drifted entry) into a new active `P#`: attempts are copied chronologically (with `origin` provenance), `tags`/`aka` are merged deterministically, `supersedes` lists the source IDs, and every source entry remains intact on disk marked `archived: true` with `superseded_by` pointing to the new `P#`. No accepted entry is ever deleted.
6. **Advisory multi-agent locking (`.sim/.lock`):** All mutating operations across MCP, DSH, and CLI (`init`, `queue`, `promote`, `propose`, `select`, `archive`, `consolidate`) acquire `.sim/.lock` in the primary worktree with atomic `O_CREAT | O_EXCL`, jittered retry, timeout, and race-safe stale-lock recovery (dead local PID or expired mtime/age).

---

## 6. Briefings & Static Instruction Pointers

`summary` prints the SIM briefing of non-archived evaluated problems:
- **Tag filtering:** When `tags` / `--tag` is passed, visible problems are filtered to non-archived problems carrying **all** requested tags (case-insensitive, matching `find`).
- **Deterministic ordering:** Visible problems are sorted by `updated_at` descending, then `P#` ID descending.
- **Header brackets:** Each problem line shows `[tags | verdict counts]` (omitting empty `tags`, plus `archived` in `find`), e.g.:
  `- **P1** [db, concurrency | 2 falsified, 1 fixed]: Connection pool deadlocks under concurrent reconnects`
- **All-full or all-1-line index:**
  - If rendering all visible problems in full fits within `budget` (`options.budget ?? cfg.summary_budget_chars ?? 16000`), `summary` renders every visible problem in full.
  - If it exceeds `budget`, `summary` renders every visible problem as a 1-line index entry (`-> sim find --id P#`) preceded by a brief note explaining that full output exceeded the budget and suggesting `find` with `id` (which accepts multiple IDs in one call: `sim find --id P1,P3` or `id: "P1,P3"`) or filtering with `tags` / `query`.
- **Appendix D.2 briefing instructions:** `summary` includes 7 concise numbered rules (`How to use these entries:`) modeled on Appendix D.2 of arXiv:2611.18856: treat entries as prior experience, jump to Git commits via inline short SHAs `[@abc1234]` or check files/evidence via `find` (`id`), match existing problems first, revisit `falsified` or override `fixed` when warranted by new evidence, use `consolidate` only for verified shared root causes or drifted framing and `archive` only for obsolete entries, and follow the `queue` → `promote` recording discipline.
- **Coordinator-only pending queue visibility:** Default `summary` hides `.sim/queue.json` so workers never see unaccepted entries. Passing `include_queue: true` (`sim summary --include-queue`) appends `### Pending Queue` in both full and 1-line index modes, and `find` (`id: "Q1"`) inspects full queued item details.
- **Static pointer block (`renderStaticPointer`):** Synced instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) hold a concise static 4-rule fenced block leading with `PULL_RULE`, covering `summary`, queueing criteria (`queue_rule`), tooling and `.sim/skill-drafts/` drafting (`tool_rule` — governing standalone skills even when `tools_dir` is disabled), and the strict `queue` → `promote` boundary. The block changes only when config changes, so re-running `init` is a no-op (`"unchanged"`) during normal development.

### 6.1 Prompt-Cache Preservation & Instruction-File Size Limits

Editing always-on instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) or hot-reloaded skill frontmatter mid-session invalidates the LLM input prompt cache for the rest of the session. In addition, coding-agent harnesses commonly truncate individual instruction files beyond **24 KB (24,000 bytes)** and truncate or demote aggregate always-on instruction files beyond **~20,000 tokens** to file path pointers.

1. **Static synced instruction blocks:** Synced blocks are written as a concise static pointer on `init`, keeping instruction files byte-identical across all ledger and tool updates so prompt caches stay warm and files stay well below size limits.
2. **Instruction-file size warnings:** `init` warns whenever any sync target exceeds 24,000 bytes (UTF-8 byte length) or deduplicated instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, plus configured `sync_targets`) exceed ~20,000 tokens (estimated at 4 UTF-8 bytes/token; symlinked files like `CLAUDE.md -> AGENTS.md` are counted once).
3. **Scratchpad drafts & coordinator promotion for tool skills:** Editing `<skills_dir>/<stem>/SKILL.md` mid-iteration invalidates the LLM prefix cache on harnesses that hot-reload skill frontmatter. Instead, workers write draft skill docs to `.sim/skill-drafts/<stem>.md` (which harnesses do not hot-reload). The coordinator reviews, finalizes, and promotes (or dismisses) drafts into `<skills_dir>/<stem>/SKILL.md` via `promote` (`sim promote --skills` / `sim promote --skill <stem> [--dismiss]`), validating frontmatter, atomically writing each skill, deleting promoted drafts, and keeping `.agents/skills/` clean.

---

## 7. Staged Git `pre-commit` Tool Gate

Tool-to-skill enforcement is harness-agnostic and staged-only so parallel work in `tools/` and scratchpad drafts (§6.1) never interfere with unrelated commits:
- `sim check-tools --staged` is read-only and inspects only staged entries under `tools_dir` via `git diff --cached --name-only -z --diff-filter=ACMR --relative -- <tools_dir>`, so unstaged WIP scripts in `tools/` never block unrelated commits.
- `init` with `install_git_hook: true` (`sim init --install-git-hook`) idempotently inserts a fenced `# SIM:PRE-COMMIT:START ... # SIM:PRE-COMMIT:END` block running `sim check-tools --staged --strict` (falling back to the bundled `dist/cli.js` when `sim` is not on `PATH`) right after the POSIX shell shebang (before any `exit`/`exec`) in the repository's `pre-commit` hook (worktree- and `core.hooksPath`-aware), preserving existing hook contents, ensuring the executable bit is set, and cleanly rejecting non-shell hooks.

---

## 8. Agent Tool & CLI Reference

All 10 agent operations have 1:1 parity across MCP tools (`dist/mcp.js`), native DSH tools (`sim_<name>`), and the `sim` CLI, plus CLI-only `sim stats` (with CLI-only flags like `--json`, `--budget`, `--staged`, and `--force` omitted from MCP/DSH schemas):

| MCP Tool | DSH Tool | CLI Command | Role & Purpose |
|---|---|---|---|
| `summary` | `sim_summary` | `sim summary [--tag t]... [--budget N] [--include-queue]` | Read-only (all agents): print the SIM briefing of accepted entries and Appendix D.2 usage instructions (full within budget, or 1-line index when over budget; `tags` requires all specified tags; pass `include_queue: true` / `--include-queue` as coordinator to inspect pending `Q#` entries). |
| `find` | `sim_find` | `sim find [--id P#\|Q#]... [query] [--tag t]... [--verdict v]... [--include-archived] [--json]` | Read-only (all agents): pass `id` (`"P1,P3"`, `"Q1"`) for full attempt history, files, evidence, live Git commit metadata, and lineage; or omit `id` to search accepted `.sim/ledger.json` entries (`tags` requires all tags; `verdicts` matches any verdict; CLI exits `1` when search has no matches). |
| `check_tools` | `sim_check_tools` | `sim check-tools [--staged] [--strict] [--json]` | Read-only (all agents & Git hook): verify executable/script tools and manifest tool subprojects in `tools_dir` have matching `<skills_dir>/<stem>/SKILL.md` frontmatter and report pending/invalid tool and standalone skill drafts in `.sim/skill-drafts/<name>.md`. |
| `queue` | `sim_queue` | `sim queue (--id P# \| --name "...") --what ... [--predicted ...] [--observed ...] [--verdict ...] [--commits ...] [--base-commit REV] [--tip-commit REV] [--backfill]` | Proposer write (all agents): stage a candidate attempt (`Q#`) in `.sim/queue.json` for coordinator review or delayed feedback (auto-captures and verifies `worktree`, `branch`, `base_commit`, `tip_commit`, and optional `commits` in Git repos). |
| `promote` | `sim_promote` | `sim promote <Q#> [--dismiss] [--continue] [--on-pushed revert\|rewrite] [...] \| sim promote --skills [--strict] [--json] \| sim promote --skill <name> [--dismiss] [--strict] [--json]` | Coordinator (or solo agent) selector: accept queued `Q#` attempts into `.sim/ledger.json` (supplying/overriding `observed`/`verdict` as needed) or dismiss them—automatically cherry-picking `base..tip` & cleaning up linked worktrees, or excising unpushed commits via `reset`/`rebase --onto` (remapping stacked `Q#` hashes); pass `continue: true` (`--continue`) after resolving cherry-pick/rebase/revert conflicts; also validates and atomically publishes or dismisses `.sim/skill-drafts/<name>.md`. |
| `propose` | `sim_propose` | `sim propose --goal TEXT [--eval-cmd CMD] [--baseline TEXT] [--setup-cmd CMD] [--count N] \| sim propose [--status \| status] [--batch B#] [--json]` | Coordinator/Selector batch lifecycle: default prepares 2–5 isolated linked Git worktrees from the primary worktree with a locked goal (rejecting nested linked worktrees and dirty tracked trees), resolving untracked worktree placement from `git config --local sim.proposeDir` > `SIM_PROPOSE_DIR` > `git config --global sim.proposeDir` > `<tmpdir>` default (`.sim/worktrees/b#-#` in-repo or `sim-<project>-<hash>/b#-#` under external mounts and `<tmpdir>`), records `.sim/proposals.json`, and prints the dispatch plan; `status: true` (`--status` / `status`) joins live Git state (cleanliness, commits ahead, merges, symlinked `node_modules`) with pending `Q#` entries and `git diff --stat`. |
| `select` | `sim_select` | `sim select (--winner Q# \| --dismiss-all) [--batch B#] [--observed TEXT] [--verdict V] [--falsified Q#:TEXT]... [--json]` | Selector finalization: promotes the winning `Q#` (or dismisses all candidates), optionally records falsified runners-up, and automatically cleans up every worktree and branch in the batch. |
| `archive` | `sim_archive` | `sim archive <P#> [--unarchive]` | Coordinator (or solo agent): hide an obsolete or no-longer-applicable problem from default briefings (`archived: true`), or restore it (`archived: false` / `--unarchive`). |
| `consolidate` | `sim_consolidate` | `sim consolidate <P#> [P# ...] --name "..." [--tags ...]` | Coordinator (or solo agent): non-destructively generalize multiple problems or re-scope a single drifted problem into a new active `P#`, merging attempts/tags/aka deterministically while archiving sources intact with `superseded_by` pointers. |
| `init` | `sim_init` | `sim init [options] [--install-git-hook] [-i] [--force]` | Setup/reconfigure: create or merge into `.sim/config.json` in the primary worktree (never overwriting ledger), apply VCS mode (`tracked` default or `local`), sync static pointer blocks, warn on oversized instruction files or undocumented tools, and optionally chain the staged `pre-commit` hook into existing POSIX shell hooks. |
| — | — | `sim stats [--days N] [--include-archived] [--json] \| sim stats --reset [--json]` | CLI-only local analytics: inspect `.sim/usage.jsonl` tool calls by channel, summary budget health, zero-match search queries, and per-problem lookup/relevance counts (or wipe local metrics with `--reset`). |

Attempt verdicts: `falsified` (`✗`, default `reverted: true`), `partial` (`◐`), `fixed` (`✓`), and `regressed` (`↺`). `cwd` is required in MCP; in DSH, `cwd` is optional and defaults to the active session workspace automatically (on CLI calls, pass `-C <dir>` or run inside the project).

---

## 9. Verification & Test Suite (`pnpm test`)

- **Zero runtime dependencies:** `package.json` has no `dependencies`; built `dist/*.js` files import only `node:*` built-ins and local `./` modules.
- **Plugin manifest validation:** `agy plugin validate .` passes with 0 errors (`skills: 3`, `agents: 1`, `rules: 1`, `mcpServers: 1`).
- **Automated tests (`pnpm run typecheck && pnpm test`):** Runs TypeScript typechecking, rebuilds `dist/`, and executes the Node.js built-in test suite across unit, concurrency, integration, and packaging coverage:
  - Ledger CRUD, backdated `timestamp`, archiving/`--unarchive`, dedup and non-destructive `consolidate` (`supersedes`/`superseded_by`), `summary` all-full vs. 1-line index + `tags` filtering, multi-ID `find --id`, and `commits[]` Git traceability (`tests/ledger.test.ts`, `tests/traceability.test.ts`).
  - Multi-process `.sim/.lock` contention, stale-lock recovery, dangling-symlink safety, and timeouts (`tests/lock.test.ts`).
  - `tools/` scripts & manifest subproject discovery, frontmatter validation, tool & standalone `.sim/skill-drafts/` promotion, `--staged` filtering, fenced sync, instruction-file size warnings, VCS modes, and real `git commit` `pre-commit` hook E2E (`tests/tool-gate.test.ts`, `tests/sync.test.ts`).
  - End-to-end CLI/MCP workflows, linked-worktree cherry-pick/rebase/revert/conflict continuation, multi-worktree `propose`/`select` + untracked `sim.proposeDir` placement, `.sim/usage.jsonl` + `sim stats` analytics, `tools/e2e-run.mjs`, Cordis/DSH `apply(ctx)`, and recursive `dist/` zero-dependency packaging (`tests/cli-e2e.test.ts`, `tests/cli-git.test.ts`, `tests/mcp.test.ts`, `tests/mcp-init.test.ts`, `tests/mcp-git.test.ts`, `tests/propose.test.ts`, `tests/usage.test.ts`, `tests/e2e-run.test.ts`, `tests/packaging.test.ts`).
