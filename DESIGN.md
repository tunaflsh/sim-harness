# `sim-harness` Architecture & Design

> **Inspired by:** Self-Improvement Memory (SIM) from Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026) — distilled for **human-in-the-loop**, multi-session, and multi-agent engineering across coding-agent harnesses.

## 1. Purpose & Design Philosophy

Long-running engineering projects fail in two recurring ways across sessions and parallel agents:
1. **Repeating falsified attempts & regressing past fixes:** Chronological Git history quickly grows too large to navigate, and fresh agents rarely pull history before retrying dead ends.
2. **Rebuilding duplicate helper tools:** Agents write ad-hoc inspection, capture, or diff scripts without documenting them as discoverable skills, so later agents rebuild the same tools.

`sim-harness` solves both with **zero runtime dependencies and minimal surface area**:
- **Experiment log (observed outcomes only):** Entries record the observed outcome of a tested attempt (`what`, `observed`, `verdict`: `falsified | partial | fixed | regressed`, optional `predicted`) grouped by problem, specifically to prevent **repetition** and **regression**. `falsified` attempts default to `reverted: true` (with `--no-reverted` / `reverted: false` opt-out); other verdicts default to `reverted: false` (with `--reverted` opt-in).
- **Focused 9-tool agent surface + 10-command CLI:** `src/mcp.ts` (`dist/mcp.js`) implements a zero-dependency JSON-RPC 2.0 stdio MCP server exposing 9 focused tools with narrow typed schemas (`additionalProperties: false`): 2 read-only (`summary`, `find`), 1 read-or-draft-management (`check_tools`), 1 safe-by-default experiment recorder (`record`), and 5 coordinator/selector tools (`propose`, `select`, `archive`, `consolidate`, `init`), each requiring `cwd`. In DSH/Cordis, `src/index.ts` registers all 3 bundled skills (`skills/<dir>/SKILL.md`: `/sim`, `/sim-propose`, and `/sim-select`, via `ctx.skills.registerProvider`) and all 9 native tools prefixed as `sim_<name>` (`ctx.tools.register`, where `cwd` is optional and defaults to the active session workspace via `ctx.get("workingDirectory")`, and `isConcurrencySafe(args)` returns `true` for `sim_summary`, `sim_find`, and read-only `sim_check_tools` without `promote`/`dismiss`). The `sim` CLI (`src/cli.ts`) exposes all 9 commands plus CLI-only `sim stats` for local usage and ledger-relevance analytics (accepting legacy `queue`/`promote` entries in `.sim/usage.jsonl` for backward compatibility).
- **Explicit archiving (`archived: boolean`):** Problems stay visible with their verdict counts (`2 falsified, 1 fixed`) until explicitly archived via `archive` (restored via `archive` with `archived: false` / `--unarchive`). Promoting against an archived problem fails with a clear hint pointing to `archive` (or `superseded_by`).
- **Cache-friendly pull-first briefing (`summary`) + minimal static pointer in instruction files:** `summary` prints the SIM briefing of accepted entries headed by 5 concise usage rules adapted from Appendix D.2 of arXiv:2611.18856 plus the repo's `Recording policy` (`queue_rule`) and `Tooling policy` (`tool_rule`), and accepts optional `extra_cwds` (`--extra-cwds` on CLI) to combine multiple SIM workspaces in one call without repeating shared rules. Always-on instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) receive only a minimal 2-line static fenced pointer block (`<!-- SIM:START --> ... <!-- SIM:END -->`) covering `summary` pull and the worker safety boundary—keeping instruction files ~70% smaller and byte-identical across ledger, `queue_rule`, `tool_rule`, and tool changes (§6.1).
- **Budget-aware full or 1-line index (`summary_budget_chars: 16000`):** Small and medium ledgers (~10–15 problems, ~4k tokens) render in full; when the full briefing exceeds `summary_budget_chars`, `summary` renders every visible problem as a 1-line index entry (`-> sim find --id P#`) so agents can pull one or more full histories in a single `find` (`id: "P1,P2"`) call or search by `query` / `verdicts`.
- **Multi-agent file locking & primary-worktree resolution:** All mutating operations across MCP, DSH, and CLI coordinate through `.sim/.lock` (with jittered retry, timeout, and race-safe stale-lock recovery) so parallel swarm/agent workers cannot clobber `next_id`, `ledger.json`, `queue.json`, or synced instruction files. When invoked from a linked Git worktree, ledger and queue operations (`summary`, `find`, `record`, `archive`, `consolidate`) automatically resolve to the primary worktree's `.sim/`, while `check_tools` inspects and promotes drafts against the calling worktree's `tools/`, `<skills_dir>/`, and `.sim/skill-drafts/` using the primary worktree's `.sim/config.json`. Running `init` inside a linked worktree is rejected with a hint pointing to the primary worktree.
- **Safe-by-default `record` + decoupled `check_tools`:** `record` manages experiment memory only. By default (`promote` omitted), `record` safely stages `Q#` in `.sim/queue.json` without touching `.sim/ledger.json` or Git, capturing read-only Git provenance (`worktree`, `branch`, `base_commit`, `tip_commit`, and optional verified `commits`). Solo agents and top-level coordinators pass `promote: true` on `record` with `observed` and `verdict` to record and auto-commit `.sim/ledger.json` in one call, or review queued `Q#` entries with `promote: true`, `dismiss: true`, or `continue: true`. `record` mechanically rejects `promote: true` or `dismiss: true` inside active `/sim-propose` batch worktrees listed in `.sim/proposals.json`. Accepting non-reverted entries cherry-picks unlanded `base_commit..tip_commit` commits onto primary, auto-captures landed SHAs into `commits[]`, carries over any `.sim/skill-drafts/*.md` files from a linked worktree to primary's `.sim/skill-drafts/` before removing it, and cleans up unshared linked worktrees/branches; dismissing or promoting `reverted: true` drops unshared worktrees/branches or excises unpushed commits via `reset`/`rebase --onto` while remapping later stacked `Q#` hashes and guarding pushed upstream commits (`on_pushed: "revert"` or `"rewrite"`). Any cherry-pick, rebase, or revert conflict persists `pending_git_op` on `Q#` for `record({ id: "Q#", continue: true })`. Solo agents and top-level coordinators edit `<skills_dir>/<name>/SKILL.md` directly and keep skills up to date when modifying tools or runtime capabilities; subagents and workers draft in `.sim/skill-drafts/<name>.md` (excluded via `.git/info/exclude`) for coordinator acceptance or dismissal via `check_tools` (`promote: true` / `dismiss: true`). `check_tools` also validates all `<skills_dir>/*/SKILL.md` frontmatter (including standalone skills outside `tools_dir`) in both full and `--staged` pre-commit hook modes.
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
├── CHANGELOG.md              # SemVer release & migration notes injected on harness_version mismatch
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
│   └── subagents.md          # Antigravity conditional rule for /swarm, /teamwork, /boost, and define_subagent
├── src/                      # TypeScript source (Node.js 20+ built-ins only, 4-layer acyclic modules)
│   ├── core/                 # Layer 0: errors, utils, fs (atomicWrite/JSON), advisory lock, git & fenced helpers
│   ├── config.ts             # Layer 1: .sim/config.json schema, harness_version, primary-worktree roots, advisory project lock
│   ├── migrations.ts         # Layer 1: SemVer harness_version mismatch gate and CHANGELOG.md section slicing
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
│   ├── dsh.ts                # Layer 3: Cordis/DSH plugin apply() registering 3 bundled skills and 9 sim_* tools
│   ├── index.ts              # Public library facade + DSH entry point
│   ├── cli.ts                # `sim` CLI entry point (10 commands, #!/usr/bin/env node)
│   └── mcp.ts                # 9-tool stdio MCP server entry point (#!/usr/bin/env node)
├── bin/
│   └── sim                   # Executable CLI shim auto-exposed on $PATH by Antigravity plugin loader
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
    ├── migrations.test.ts
    ├── e2e-run.test.ts
    ├── packaging.test.ts
    └── fixtures/
        └── toy_project/      # Minimal fixture for E2E CLI & MCP tests
```

### Antigravity Plugin Contract (`plugin.json` & `mcp_config.json`)
- `plugin.json` declares `name`, `displayName`, `description`, `version` (`"3.3.0"`), and `suggestedPrompts` (validated by `agy plugin validate .`).
- `mcp_config.json` declares the `"mcp"` stdio server invoking `node` on `${PLUGIN_ROOT}/dist/mcp.js`.

### Package & DSH/Cordis Contract (`package.json` & `cordis.patch.yml`)
- `"type": "module"`, `"bin": { "sim": "./dist/cli.js" }`, zero runtime `"dependencies"`, `"files": ["bin", "dist", "skills", "agents", "rules", "plugin.json", "mcp_config.json", "cordis.patch.yml", "CHANGELOG.md", "README.md", "DESIGN.md"]`.
- `"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }` and `"exports"` exposing `"."`, `"./cordis.patch.yml"`, and `"./package.json"` so `dsh plugin add github:<owner>/sim-harness` and `pnpm add -g` work from the same package root.
- `src/index.ts` exports `inject = ["skills", "tools"]` and `apply(ctx)`, registering all 3 bundled skills (`/sim`, `/sim-propose`, and `/sim-select`) via `ctx.skills.registerProvider(...)` and all 9 native `sim_<name>` tools via `ctx.tools.register(...)` (resolving session workspace `cwd` via `ctx.get("workingDirectory")`).

---

## 3. Project Onboarding (`/sim`)

In agent sessions, `/sim` inspects instruction files, scripts, existing skills, build footprint, git history, and notes first, explains SIM in plain English, and leads a tailored setup & workflow design conversation before modifying anything. After confirmation, it runs `init` (including an optional tailored `queue_rule` or `tool_rule` and `install_git_hook: true` if confirmed), applies any confirmed host-local `git config sim.proposeDir` setting, records confirmed historical attempts via `record` (`promote: true`, `backfill: true`, with `commits` and optional `timestamp`), handles `consolidate`/`archive` if confirmed, writes tool or standalone skills directly in `<skills_dir>/<name>/SKILL.md`, and publishes or dismisses any pending worker drafts in `.sim/skill-drafts/` via `check_tools` (`promote: true` / `dismiss: true`).

`.sim/config.json` stamps `version` (`CONFIG_VERSION = 2`) and `harness_version` (`major.minor.patch`). Whenever the installed `sim-harness` version diverges from `.sim/config.json`, every SIM tool and CLI command other than `init` fails fast with migration guidance and the intervening `CHANGELOG.md` release notes so agents can run `init` and migrate repo state without relying on `/sim`.

Under the hood, `init` / `sim init` accepts flat configuration options (also editable via `sim init -i` / CLI flags; re-running `init` preserves `.sim/ledger.json` and re-syncs instruction files):

1. **Tools & skills convention:**
   - `tools_dir` (default `"tools"`, or `""` to disable `tools_dir` coverage checks while keeping standalone `.sim/skill-drafts/` promotion enabled),
   - `skills_dir` (default `".agents/skills"`),
   - `tool_gate_mode`: `"enforce"`, `"warn"`, or `"off"`,
   - `tools_ignore`: optional filename glob patterns in `tools_dir` to skip during tool checks (`--tools-ignore GLOB` repeatable on CLI).
2. **Summary budget:**
   - `summary_budget_chars`: char budget (default `16000`, ~4k tokens) before `summary` switches from full entries to a 1-line index of all visible problems.
3. **VCS, sync targets & briefing policies:**
   - `vcs_mode`: `"tracked"` (commit `.sim/`, default) or `"local"` (adds `.sim/` to `.git/info/exclude`, leaving `.gitignore` untouched).
   - `sync_targets`: relative instruction file paths (`["AGENTS.md"]` default; also e.g. `"CLAUDE.md"`, `"GEMINI.md"`), each updated via fenced `<!-- SIM:START --> ... <!-- SIM:END -->` blocks.
   - `queue_rule`: optional custom recording policy rendered in `summary` (`--queue-rule TEXT` on CLI; empty string resets to default; changing it does not rewrite instruction files).
   - `tool_rule`: optional custom tooling policy rendered in `summary` to match repo runtime tooling conventions (`--tool-rule TEXT` on CLI; empty string resets to default; changing it does not rewrite instruction files).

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
│   ├── skill-drafts/<name>.md       # Scratchpad worker skill drafts, excluded in .git/info/exclude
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

Empty arrays (`files`, `evidence`, `commits`) and default booleans (`archived: false`, `reverted: false`) are omitted on disk and hydrated on read. Legacy `tags` fields in older `.sim/ledger.json` or `.sim/queue.json` files are ignored on load and stripped on save.

### Ledger Invariants
1. **Safe-by-default `record` lifecycle:** Calling `record` without `promote` stages a pending `Q#` in `.sim/queue.json` without touching `.sim/ledger.json` or Git. Entries enter `.sim/ledger.json` only when evaluated with `observed` and `verdict` via `record` with `promote: true` (1-step or promoting a queued `Q#`), or via `consolidate` from existing evaluated problems.
2. **Explicit archiving (`archived: boolean`):** Non-archived problems remain visible with their verdict counts until archived via `archive` (restored via `archive` with `archived: false` / `--unarchive`) or superseded via `consolidate`. Promoting against an archived problem fails with a clear hint pointing to `archive` (or `superseded_by` when applicable).
3. **Concise by construction & non-blocking hygiene warnings:** `what` (what was tried and why) and `observed` are required 1–2 sentence summaries on accepted attempts; `predicted` is optional. Across stage and promote, `record` emits non-blocking soft warnings for long fields (`> 280` chars), appending to high-attempt `P#` targets (`>= 8` existing attempts), wave/milestone changelog prefixes, and buried falsified/reverted tries inside `fixed` or `partial` entries. Raw logs, diffs, and traces live as path pointers in `evidence[]`.
4. **`reverted` defaults:** `verdict === "falsified"` defaults to `reverted: true` (opt out via `reverted: false` / `--no-reverted`); `partial`, `fixed`, and `regressed` default to `reverted: false` (opt in via `reverted: true` / `--reverted`).
5. **Zero destructive operations & non-destructive `consolidate`:** Promoting a normalized duplicate name reuses the existing active `P#`. Because long-running projects experience goal drift and model swaps, `consolidate` lets the coordinator generalize multiple related problems (or re-scope a single drifted entry) into a new active `P#`: attempts are copied chronologically (with `origin` provenance), `aka` aliases are merged deterministically, `supersedes` lists the source IDs, and every source entry remains intact on disk marked `archived: true` with `superseded_by` pointing to the new `P#`. No accepted entry is ever deleted.
6. **Advisory multi-agent locking (`.sim/.lock`):** All mutating operations across MCP, DSH, and CLI (`init`, `record`, `check_tools` with `promote`/`dismiss`, `propose`, `select`, `archive`, `consolidate`) acquire `.sim/.lock` in the primary worktree with atomic `O_CREAT | O_EXCL`, jittered retry, timeout, and race-safe stale-lock recovery (dead local PID or expired mtime/age).

---

## 6. Briefings & Static Instruction Pointers

`summary` prints the SIM briefing of non-archived evaluated problems:
- **Deterministic ordering:** Visible problems are sorted by `updated_at` descending, then `P#` ID descending.
- **Header brackets:** Each problem line shows `[verdict counts]` (plus `archived` in `find`), e.g.:
  `- **P1** [2 falsified, 1 fixed]: Connection pool deadlocks under concurrent reconnects`
- **All-full or all-1-line index (per workspace):**
  - If rendering all visible problems in full fits within `budget` (`options.budget ?? cfg.summary_budget_chars ?? 16000`), `summary` renders every visible problem in full. In multi-workspace mode (`extra_cwds`), the budget applies independently to each workspace.
  - If it exceeds `budget`, `summary` renders every visible problem as a 1-line index entry (`-> sim find --id P#`) preceded by a brief note explaining that full output exceeded the budget and suggesting `find` with `id` (which accepts multiple IDs in one call: `sim find --id P1,P3` or `id: "P1,P3"`) or searching with `query` / `verdicts`.
- **Appendix D.2 briefing instructions & repo policies:** `summary` includes 5 concise numbered rules (`How to use these entries:`) modeled on Appendix D.2 of arXiv:2611.18856 plus the repo's `Recording policy` (`queue_rule`) and `Tooling policy` (`tool_rule`). Passing `extra_cwds` (`sim summary --extra-cwds DIR...`) prints the shared rules once followed by a `## Workspace:` section for each deduplicated SIM workspace.
- **Coordinator-only pending queue visibility:** Default `summary` hides `.sim/queue.json` so workers never see unaccepted entries. Passing `include_queue: true` (`sim summary --include-queue`) appends `### Pending Queue` in both full and 1-line index modes, and `find` (`id: "Q1"`) inspects full queued item details.
- **Minimal cache-stable pointer block (`renderStaticPointer`):** Synced instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) hold a minimal 2-line fenced stub (`PULL_RULE` + the subagent/worker boundary). Because `queue_rule`, `tool_rule`, and `tools_dir` render inside `summary` rather than `AGENTS.md`, updating policies or running `init` leaves instruction files untouched and preserves LLM prompt caches.

### 6.1 Prompt-Cache Preservation & Instruction-File Size Limits

Editing always-on instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) or hot-reloaded skill frontmatter mid-session invalidates the LLM input prompt cache for the rest of the session. In addition, coding-agent harnesses commonly truncate individual instruction files beyond **24 KB (24,000 bytes)** and truncate or demote aggregate always-on instruction files beyond **~20,000 tokens** to file path pointers.

1. **Static synced instruction blocks (top-of-file insertion):** Synced blocks are prepended at the top of instruction files (immediately after leading YAML frontmatter when present) so oversized files do not drop SIM instructions under 24 KB truncation, and existing blocks change only when `skills_dir` or `sync_targets` changes—so instruction files stay byte-identical across ledger, `queue_rule`, `tool_rule`, `tools_dir`, and tool updates.
2. **Instruction-file size warnings:** `init` warns whenever any sync target exceeds 24,000 bytes (UTF-8 byte length) or deduplicated instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, plus configured `sync_targets`) exceed ~20,000 tokens (estimated at 4 UTF-8 bytes/token; symlinked files like `CLAUDE.md -> AGENTS.md` are counted once).
3. **Direct solo skill edits vs. worker scratchpad drafts:** Solo agents and top-level coordinators edit `<skills_dir>/<name>/SKILL.md` directly without redundant draft round-trips, while subagents and workers write draft skill docs to `.sim/skill-drafts/<name>.md` to avoid concurrent edit collisions and mid-iteration cache churn. Coordinators validate and accept or dismiss worker drafts into `<skills_dir>/<name>/SKILL.md` via `check_tools` (`promote: true` / `dismiss: true`, or `sim check-tools --promote` / `--dismiss --skill <name>`).

---

## 7. Staged Git `pre-commit` Tool Gate

Tool-to-skill enforcement is harness-agnostic and staged-only so parallel work in `tools/` and scratchpad drafts (§6.1) never interfere with unrelated commits:
- `sim check-tools --staged` is read-only and inspects staged entries under `tools_dir` and staged skill files under `skills_dir` via `git diff --cached --name-only -z --diff-filter=ACMR --relative`, so unstaged WIP scripts never block unrelated commits while broken directly-edited standalone skills are caught before commit.
- `init` with `install_git_hook: true` (`sim init --install-git-hook`) idempotently inserts a fenced `# SIM:PRE-COMMIT:START ... # SIM:PRE-COMMIT:END` block running `sim check-tools --staged --strict` (falling back to the bundled `dist/cli.js` when `sim` is not on `PATH`) right after the POSIX shell shebang (before any `exit`/`exec`) in the repository's `pre-commit` hook (worktree- and `core.hooksPath`-aware), preserving existing hook contents, ensuring the executable bit is set, and cleanly rejecting non-shell hooks.

---

## 8. Agent Tool & CLI Reference

All 9 agent operations have 1:1 parity across MCP tools (`dist/mcp.js`), native DSH tools (`sim_<name>`), and the `sim` CLI, plus CLI-only `sim stats` (with CLI-only flags like `--json`, `--budget`, `--staged`, and `--force` omitted from MCP/DSH schemas). Every MCP tool name and parameter name is also accepted verbatim on the CLI (including `--cwd`, `check_tools`, automatic `--snake_case` to `--kebab-case` normalization, and `--flag=true|false` boolean values):

| MCP Tool | DSH Tool | CLI Command | Role & Purpose |
|---|---|---|---|
| `summary` | `sim_summary` | `sim summary [--extra-cwds DIR...] [--budget N] [--include-queue]` | Read-only (all agents): print the SIM briefing of shared rules, repo recording/tooling policies, and accepted entries (full within budget, or 1-line index when over budget; pass `extra_cwds` / `--extra-cwds` to include additional SIM workspaces in one call with shared rules printed once; pass `include_queue: true` / `--include-queue` as coordinator to inspect pending `Q#` entries). |
| `find` | `sim_find` | `sim find [--id P#\|Q#]... [query \| --query TEXT] [--verdict v]... [--include-archived] [--json]` | Read-only (all agents): pass `id` (`"P1,P3"`, `"Q1"`) for full attempt history, files, evidence, live Git commit metadata, and lineage; or omit `id` to search accepted `.sim/ledger.json` entries (`verdicts` matches any verdict; CLI exits `1` when search has no matches). |
| `check_tools` | `sim_check_tools` | `sim check-tools [--staged] [--strict] [--json] \| sim check-tools --promote [--skill <name>] [--strict] [--json] \| sim check-tools --dismiss --skill <name>` | Read-only by default (all agents & Git hook): verify `tools_dir` coverage, `<skills_dir>/*/SKILL.md` frontmatter, and pending `.sim/skill-drafts/<name>.md`. Coordinators pass `promote: true` or `dismiss: true` (with `skill`) to publish or delete worker skill drafts. |
| `record` | `sim_record` | `sim record (--id P# \| --name "...") --what ... [options] [--promote] [--on-pushed revert\|rewrite] \| sim record <Q#> (--promote \| --dismiss \| --continue) [options]` | Safe-by-default experiment recorder: omits `promote` to stage `Q#` in `.sim/queue.json` with verified Git provenance (safe for subagents/workers); solo agents and coordinators pass `promote: true` for atomic 1-step recording and ledger auto-commit, or target `<Q#>` with `promote: true`, `dismiss: true`, or `continue: true`. |
| `propose` | `sim_propose` | `sim propose --goal TEXT [--eval-cmd CMD] [--baseline TEXT] [--setup-cmd CMD] [--count N] \| sim propose (--status \| status) [--batch-id B#] [--json]` | Coordinator/Selector batch lifecycle: default prepares 2–16 isolated linked Git worktrees (default 3; 2–5 for general comparisons, up to 16 for structured sweeps like fractional factorials) from the primary worktree with a locked goal (rejecting nested linked worktrees and dirty tracked trees), resolving untracked worktree placement from `git config --local sim.proposeDir` > `SIM_PROPOSE_DIR` > `git config --global sim.proposeDir` > `<tmpdir>` default (`.sim/worktrees/b#-#` in-repo or `sim-<project>-<hash>/b#-#` under external mounts and `<tmpdir>`), records `.sim/proposals.json`, and prints the dispatch plan; `status: true` (`--status` / `status`) joins live Git state (cleanliness, commits ahead, merges, symlinked `node_modules`) with pending `Q#` entries and `git diff --stat`. |
| `select` | `sim_select` | `sim select (--winner Q# \| --dismiss-all) [--batch-id B#] [--observed TEXT] [--verdict V] [--problem-id P# \| --name "..."] [--falsified Q#:TEXT]... [--json]` | Selector finalization: promotes the winning `Q#` (or dismisses all candidates), automatically groups the winner and any `falsified` runners-up onto one shared `P#` (with optional `problem_id` or `name` override), and automatically cleans up every worktree and branch in the batch. |
| `archive` | `sim_archive` | `sim archive (<P#> \| --id <P#>) [--unarchive \| --archived=false]` | Coordinator (or solo agent): hide an obsolete or no-longer-applicable problem from default briefings (`archived: true`), or restore it (`archived: false` / `--unarchive`). |
| `consolidate` | `sim_consolidate` | `sim consolidate (<P#> [P# ...] \| --sources <P#>...) --name "..."` | Coordinator (or solo agent): non-destructively generalize multiple problems or re-scope a single drifted problem into a new active `P#`, merging attempts and `aka` deterministically while archiving sources intact with `superseded_by` pointers. |
| `init` | `sim_init` | `sim init [options] [--install-git-hook] [-i] [--force]` | Setup/reconfigure: create or merge into `.sim/config.json` in the primary worktree (never overwriting ledger), apply VCS mode (`tracked` default or `local`), sync static pointer blocks, warn on oversized instruction files or undocumented tools, and optionally chain the staged `pre-commit` hook into existing POSIX shell hooks. |
| — | — | `sim stats [--days N] [--include-archived] [--json] \| sim stats --reset [--json]` | CLI-only local analytics: inspect `.sim/usage.jsonl` tool calls by channel, summary budget health, zero-match search queries, and per-problem lookup/relevance counts (or wipe local metrics with `--reset`). |

Attempt verdicts: `falsified` (`✗`, default `reverted: true`), `partial` (`◐`), `fixed` (`✓`), and `regressed` (`↺`). `cwd` is required in MCP; in DSH, `cwd` is optional and defaults to the active session workspace automatically (on CLI calls, pass `-C <dir>`, `--cwd <dir>`, or run inside the project).

---

## 9. Verification & Test Suite (`pnpm test`)

- **Zero runtime dependencies:** `package.json` has no `dependencies`; built `dist/*.js` files import only `node:*` built-ins and local `./` modules.
- **Plugin manifest validation:** `agy plugin validate .` passes with 0 errors (`skills: 3`, `agents: 1`, `rules: 1`, `mcpServers: 1`).
- **Automated tests (`pnpm run typecheck && pnpm test`):** Runs TypeScript typechecking, rebuilds `dist/`, and executes the Node.js built-in test suite across unit, concurrency, integration, and packaging coverage:
  - Ledger CRUD, backdated `timestamp`, archiving/`--unarchive`, dedup and non-destructive `consolidate` (`supersedes`/`superseded_by`), `summary` all-full vs. 1-line index, multi-ID `find --id`, legacy `tags` stripping, and `commits[]` Git traceability (`tests/ledger.test.ts`, `tests/traceability.test.ts`).
  - Multi-process `.sim/.lock` contention, stale-lock recovery, dangling-symlink safety, and timeouts (`tests/lock.test.ts`).
  - `tools/` scripts & manifest subproject discovery, frontmatter validation, tool & standalone `.sim/skill-drafts/` promotion, `--staged` filtering, fenced sync, instruction-file size warnings, VCS modes, and real `git commit` `pre-commit` hook E2E (`tests/tool-gate.test.ts`, `tests/sync.test.ts`).
  - End-to-end CLI/MCP workflows, linked-worktree cherry-pick/rebase/revert/conflict continuation, multi-worktree `propose`/`select` + untracked `sim.proposeDir` placement, `.sim/usage.jsonl` + `sim stats` analytics, `tools/e2e-run.mjs`, Cordis/DSH `apply(ctx)`, and recursive `dist/` zero-dependency packaging (`tests/cli-e2e.test.ts`, `tests/cli-git.test.ts`, `tests/mcp.test.ts`, `tests/mcp-init.test.ts`, `tests/mcp-git.test.ts`, `tests/propose.test.ts`, `tests/usage.test.ts`, `tests/e2e-run.test.ts`, `tests/packaging.test.ts`).
