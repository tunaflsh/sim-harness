# `sim-harness` Architecture & Design

> **Inspired by:** Self-Improvement Memory (SIM) from Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026) — distilled for **human-in-the-loop**, multi-session, and multi-agent engineering across coding-agent harnesses.

## 1. Purpose & Design Philosophy

Long-running engineering projects fail in two recurring ways across sessions and parallel agents:
1. **Repeating falsified attempts & regressing past fixes:** Chronological Git history quickly grows too large to navigate, and fresh agents rarely pull history before retrying dead ends.
2. **Rebuilding duplicate helper tools:** Agents write ad-hoc inspection, capture, or diff scripts without documenting them as discoverable skills, so later agents rebuild the same tools.

`sim-harness` solves both with **zero runtime dependencies and minimal surface area**:
- **Experiment log (observed outcomes only):** Entries record the observed outcome of a tested attempt (`what`, `observed`, `verdict`: `falsified | partial | fixed | regressed`, optional `predicted`) grouped by problem, specifically to prevent **repetition** and **regression**. `falsified` attempts default to `reverted: true` (with `--no-reverted` / `reverted: false` opt-out); other verdicts default to `reverted: false` (with `--reverted` opt-in).
- **Unified `sim` agent tool + CLI surface:** `src/mcp.ts` (`dist/mcp.js`) implements a zero-dependency JSON-RPC 2.0 stdio MCP server exposing one compact tool named `sim` (12 actions, requiring `action` and `cwd`, with `init` options grouped under `config` to keep always-loaded schema overhead low). In DSH/Cordis, `src/index.ts` registers the `/sim` skill (`ctx.skills.registerProvider`) and the native `sim` tool (`ctx.tools.register`, where `cwd` is optional and defaults to the active session workspace via `ctx.get("workingDirectory")`). The `sim` CLI (`src/cli.ts`) provides the same operations for human terminal use and Git hooks.
- **Explicit archiving (`archived: boolean`):** Problems stay visible with their verdict counts (`2 falsified, 1 fixed`) until explicitly archived via `archive` (restored via `unarchive`). Logging against an archived problem fails with a clear hint unless `reopen` / `--reopen` is passed.
- **Cache-friendly pull-first briefing (`summary`) + short static pointer in instruction files:** `summary` prints the SIM briefing of recorded experiment outcomes. Day-to-day agent rules live in a short static fenced pointer block (`<!-- SIM:START --> ... <!-- SIM:END -->`) written on `init`/`sync` into configured instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) plus the `sim` tool description and `/sim` skill description—leveraging progressive disclosure while keeping instruction files unchanged during ledger updates (§6.1).
- **Budget-aware full or 1-line index (`summary_budget_chars: 16000`):** Small and medium ledgers (~10–15 problems, ~4k tokens) render in full; when the full briefing exceeds `summary_budget_chars`, `summary` renders every visible problem as a 1-line index entry (`-> sim show P#`) so agents can pull one or more full histories in a single `show` call or filter by `tags` / `find`.
- **Multi-agent file locking:** All mutating operations across MCP, DSH, and CLI coordinate through `.sim/.lock` (with jittered retry, timeout, and race-safe stale-lock recovery) so parallel swarm/agent workers cannot clobber `next_id`, `ledger.json`, or synced instruction files.
- **Harness-agnostic staged tool gate & draft promotion:** Agents draft new or updated tool skills in `.sim/skill-drafts/<name>.md` without modifying `.agents/skills/` mid-run. Read-only `check_tools` surfaces missing skills and pending/orphan drafts; `check_tools` with `promote: true` (`sim check-tools --promote`) deterministically validates and promotes finalized drafts into `<skills_dir>/<name>/SKILL.md` (removing promoted drafts). The optional staged Git `pre-commit` hook (`install_git_hook` / `sim install-git-hook`) inspects only staged files under `tools_dir` (using bundled `dist/cli.js` if `sim` is not on `PATH`), so unstaged WIP scripts never block unrelated commits. `init` also runs a read-only tool check and emits a non-fatal warning if existing scripts lack valid `SKILL.md` docs.
- **Onboarding (`/sim`):** `skills/sim/SKILL.md` is purely the user-invoked onboarding runbook: inspect instruction files, scripts, skills, git history, and notes read-only first, review tool and experiment-log consolidation with the user, and write `.sim/`, `.agents/skills/`, and synced instruction files only after confirmation.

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
├── tsconfig.test.json        # Compiles tests/ -> .test-dist/ for pnpm test
├── DESIGN.md                 # Architecture, schema, and tool/CLI reference
├── README.md                 # User-facing overview, install, and usage
├── skills/
│   └── sim/
│       └── SKILL.md          # Open-standard /sim onboarding skill
├── src/                      # TypeScript source (Node.js 20+ built-ins only)
│   ├── index.ts              # Public library exports + Cordis/DSH apply() (skills, tools)
│   ├── config.ts             # .sim/config.json load/validate/write, atomicWrite, .sim/.lock
│   ├── ledger.ts             # Evaluated-only ledger CRUD, archive/--reopen, dedup/merge/aliases, import, summary
│   ├── tool-gate.ts          # tools_dir <-> skills_dir/<name>/SKILL.md check, --staged git diff filter, YAML frontmatter
│   ├── sync.ts               # Fenced sync, instruction-file size warnings, VCS mode, install-git-hook
│   ├── cli.ts                # `sim` CLI entry point (#!/usr/bin/env node)
│   └── mcp.ts                # Single-tool (`sim`) stdio MCP server (#!/usr/bin/env node)
├── dist/                     # Compiled zero-dependency ESM output (built by `prepare`)
└── tests/
    ├── helpers.ts
    ├── ledger.test.ts
    ├── import.test.ts
    ├── lock.test.ts
    ├── tool-gate.test.ts
    ├── sync.test.ts
    ├── cli-e2e.test.ts
    ├── mcp.test.ts
    ├── packaging.test.ts
    └── fixtures/
        └── toy_project/      # Minimal fixture for E2E CLI & MCP tests
```

### Antigravity Plugin Contract (`plugin.json` & `mcp_config.json`)
- `plugin.json` declares `name`, `displayName`, `description`, `version` (`"1.0.0"`), and `suggestedPrompts` (validated by `agy plugin validate --strict .`).
- `mcp_config.json` declares the `"mcp"` stdio server invoking `node` on `${PLUGIN_ROOT}/dist/mcp.js`.

### Package & DSH/Cordis Contract (`package.json` & `cordis.patch.yml`)
- `"type": "module"`, `"bin": { "sim": "./dist/cli.js" }`, zero runtime `"dependencies"`, `"files": ["dist", "skills", "plugin.json", "mcp_config.json", "cordis.patch.yml", "README.md", "DESIGN.md"]`.
- `"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }` and `"exports"` exposing `"."`, `"./cordis.patch.yml"`, and `"./package.json"` so `dsh plugin add github:<owner>/sim-harness` and `pnpm add -g` work from the same package root.
- `src/index.ts` exports `inject = ["skills", "tools"]` and `apply(ctx)`, registering the bundled `/sim` skill via `ctx.skills.registerProvider(...)` and the native `sim` tool via `ctx.tools.register(...)` (resolving session workspace `cwd` via `ctx.get("workingDirectory")`).

---

## 3. Project Onboarding (`/sim`)

In agent sessions, `/sim` inspects instruction files, scripts, existing skills, git history, and notes read-only first, then reviews tool and experiment-log consolidation with the user before modifying anything (falling back on empty repos to confirming the defaults in 2–3 sentences). After confirmation, it initializes `.sim/config.json`, `.sim/ledger.json`, and synced instruction targets (and runs optional `import` / `SKILL.md` / `install_git_hook` steps).

Under the hood, `sim init` / `action: "init"` accepts these configuration settings (also editable directly via `sim init -i` / CLI flags):

1. **Tools & skills convention:**
   - `tools_dir` (default `"tools"`, or `""` to disable),
   - `skills_dir` (default `".agents/skills"`),
   - `tool_gate_mode`: `"enforce"`, `"warn"`, or `"off"`.
2. **Summary budget:**
   - `summary_budget_chars`: char budget (default `16000`, ~4k tokens) before `summary` switches from full entries to a 1-line index of all visible problems.
3. **VCS & sync targets:**
   - `vcs_mode`: `"tracked"` (commit `.sim/`, default) or `"local"` (adds `.sim/` to `.git/info/exclude`, leaving `.gitignore` untouched).
   - `sync_targets`: relative instruction file paths (`["AGENTS.md"]` default; also e.g. `"CLAUDE.md"`, `"GEMINI.md"`), each updated via fenced `<!-- SIM:START --> ... <!-- SIM:END -->` blocks.

After syncing targets, `init` runs a read-only tool check and emits a non-fatal warning if `tools_dir` already contains undocumented scripts.

---

## 4. Target Project Files

```text
<project>/
├── .sim/
│   ├── config.json                  # Project-tailored settings
│   ├── ledger.json                  # Evaluated-only SIM ledger
│   ├── skill-drafts/<tool>.md       # Optional scratchpad drafts pending promotion via check_tools --promote
│   └── .lock                        # Transient advisory lockfile during mutating operations
├── AGENTS.md                        # Configured instruction file(s): AGENTS.md / CLAUDE.md / GEMINI.md
├── tools/                           # Reusable CLI-first project tools
└── .agents/
    └── skills/<tool>/SKILL.md       # Open-standard SKILL.md for every tool in tools/
```

---

## 5. SIM Ledger Schema (`.sim/ledger.json`)

Strictly stores **evaluated attempts** grouped by problem (`P#`), matching Appendix D of arXiv:2611.18856:

```json
{
  "version": 1,
  "project": "my-project",
  "next_id": 2,
  "aliases": {
    "P4": "P1"
  },
  "problems": [
    {
      "id": "P1",
      "name": "Connection pool deadlocks under concurrent reconnects",
      "archived": false,
      "tags": ["db", "concurrency"],
      "opened_at": "2026-11-28T15:10:00Z",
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
          "harness": "antigravity",
          "model": "",
          "timestamp": "2026-11-28T15:10:00Z"
        }
      ]
    }
  ]
}
```

### Ledger Invariants
1. **No unattempted entries:** A problem `P#` is created only by `log` or `import` with at least one evaluated attempt.
2. **Explicit archiving (`archived: boolean`):** Non-archived problems remain visible with their verdict counts until explicitly archived via `archive` (restored via `unarchive`). Logging against an archived problem fails with a clear hint unless `reopen` / `--reopen` is passed.
3. **Concise by construction:** `what` (what was tried and why) and `observed` are required 1–2 sentence summaries; `predicted` is optional (all soft-warn > 280 chars). Raw logs, diffs, and traces live as path pointers in `evidence[]`.
4. **`reverted` defaults:** `verdict === "falsified"` defaults to `reverted: true` (opt out via `reverted: false` / `--no-reverted`); `partial`, `fixed`, and `regressed` default to `reverted: false` (opt in via `reverted: true` / `--reverted`).
5. **Deterministic dedup & `aliases`:** Logging or importing a normalized duplicate name reuses the existing `P#`. `merge P4 P1` merges attempts chronologically and maps `"P4": "P1"` in `aliases`.
6. **Optional audit provenance:** `harness` and `model` are optional strings on attempts (omitted from compact briefings, shown in `show`).
7. **Advisory multi-agent locking (`.sim/.lock`):** All mutating operations across MCP, DSH, and CLI (`init`, `log`, `archive`, `unarchive`, `merge`, `import`, `sync`, and `install_git_hook`) acquire `.sim/.lock` with atomic `O_CREAT | O_EXCL`, jittered retry, timeout, and race-safe stale-lock recovery (dead local PID or expired mtime/age).

---

## 6. Briefings & Static Instruction Pointers

`summary` prints the SIM briefing of non-archived evaluated problems:
- **Tag filtering:** When `tags` / `--tag` is passed, visible problems are filtered to non-archived problems matching any requested tag (case-insensitive).
- **Deterministic ordering:** Visible problems are sorted by `updated_at` descending, then `P#` ID descending.
- **Header brackets:** Each problem line shows `[tags | verdict counts]` (omitting empty `tags`, plus `archived` in `show`/`find`), e.g.:
  `- **P1** [db, concurrency | 2 falsified, 1 fixed]: Connection pool deadlocks under concurrent reconnects`
- **All-full or all-1-line index:**
  - If rendering all visible problems in full fits within `budget` (`options.budget ?? cfg.summary_budget_chars ?? 16000`), `summary` renders every visible problem in full.
  - If it exceeds `budget`, `summary` renders every visible problem as a 1-line index entry (`-> sim show P#`) preceded by a brief note explaining that full output exceeded the budget and suggesting `show` (which accepts multiple IDs in one call: `sim show P1 P3` / `sim show P1,P3` or `id: "P1,P3"`) or filtering with `tags` / `find`.
- **Static pointer block (`renderStaticPointer`):** Synced instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) hold a static fenced block containing the title and operating rules leading with `PULL_RULE` ("Pull the SIM briefing first"). The block changes only when config or sync targets change, so `sim sync` is a no-op (`"unchanged"`) during normal development.

### 6.1 Prompt-Cache Preservation & Instruction-File Size Limits

Editing always-on instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) or hot-reloaded skill frontmatter mid-session invalidates the LLM input prompt cache for the rest of the session. In addition, coding-agent harnesses commonly truncate individual instruction files beyond **24 KB (24,000 bytes)** and truncate or demote aggregate always-on instruction files beyond **~20,000 tokens** to file path pointers.

1. **Static synced instruction blocks:** Synced blocks are written as a concise static pointer on `init` (and refreshed on `sync`), keeping instruction files byte-identical across all ledger and tool updates so prompt caches stay warm and files stay well below size limits.
2. **Independent skill discovery:** The `/sim` skill's `description` carries the "pull the SIM briefing at the start of every task" rule independently of instruction-file budgets.
3. **Instruction-file size warnings:** `init` and `sync` warn whenever any sync target exceeds 24,000 bytes (UTF-8 byte length) or deduplicated instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, plus configured `sync_targets`) exceed ~20,000 tokens (estimated at 4 UTF-8 bytes/token; symlinked files like `CLAUDE.md -> AGENTS.md` are counted once).
4. **Scratchpad drafts & deterministic promotion for tool skills:** Editing `<skills_dir>/<name>/SKILL.md` mid-iteration invalidates the LLM prefix cache on harnesses that hot-reload skill frontmatter. Instead, agents write draft skill docs to `.sim/skill-drafts/<name>.md` (which harnesses do not hot-reload). Once finalized and reviewed by the coordinator (or before committing), `check_tools` with `promote: true` (`sim check-tools --promote`) validates each draft's frontmatter and atomically promotes it into `<skills_dir>/<name>/SKILL.md`, deleting the draft and keeping `.agents/skills/` clean.

---

## 7. Staged Git `pre-commit` Tool Gate

Tool-to-skill enforcement is harness-agnostic and staged-only so parallel work in `tools/` and deferred `SKILL.md` updates (§6.1) never interfere with unrelated commits:
- `sim check-tools --staged` is read-only and inspects only staged entries under `tools_dir` via `git diff --cached --name-only -z --diff-filter=ACMR --relative -- <tools_dir>`, so unstaged WIP scripts in `tools/` never block unrelated commits.
- `install_git_hook` / `sim install-git-hook` idempotently inserts a fenced `# SIM:PRE-COMMIT:START ... # SIM:PRE-COMMIT:END` block running `sim check-tools --staged --strict` (falling back to the bundled `dist/cli.js` when `sim` is not on `PATH`) right after the POSIX shell shebang (before any `exit`/`exec`) in the repository's `pre-commit` hook (worktree- and `core.hooksPath`-aware), preserving existing hook contents, ensuring the executable bit is set, and cleanly rejecting non-shell hooks.

---

## 8. Existing-Project Onboarding (`import` & `/sim`)

- `sim import <batch.json | -> [--dry-run] [--archive-resolved] [--json]` (or tool `action: "import"`):
  - Atomically validates the entire batch on an in-memory clone before writing anything (any invalid problem or unevaluated attempt fails with zero disk changes).
  - Deduplicates problems by normalized name (or resolves existing `id`/aliases), deduplicates identical attempts, defaults `reverted: true` for `falsified`, sorts chronologically, and renumbers attempts.
  - `dry_run` / `--dry-run` validates and reports counts without modifying disk.
  - `archive_resolved` / `--archive-resolved` marks imported problems whose latest attempt has `verdict === "fixed"` as `archived: true`.
  - Runs under `.sim/.lock`.
- User-invoked `/sim` in `skills/sim/SKILL.md` inspects the repo first (instruction files, scripts, skills, git history, and notes), reviews tool and experiment-log consolidation with the user (validating candidate `import` entries via `dry_run` when `.sim/` exists), and then runs `init`, `import`, `SKILL.md` generation, and `check_tools` after confirmation.

---

## 9. Agent Tool & CLI Reference

All 12 operations are exposed via the single `sim` agent tool (native in DSH, stdio MCP in Antigravity and other MCP clients) and the optional `sim` CLI:

| Tool `action` | CLI Command | Purpose |
|---|---|---|
| `init` | `init` | Create or update `.sim/config.json` + `.sim/ledger.json`, apply VCS mode (`tracked` or `.git/info/exclude`), sync managed instruction blocks, and warn if `tools_dir` has undocumented scripts. Ledger is never overwritten. |
| `log` | `log` | Record an evaluated attempt (`what`, `observed`, `verdict`, optional `predicted`; `id` or `name`). `falsified` defaults `reverted: true` (`--no-reverted` to opt out); other verdicts default `false` (`--reverted` to opt in). Blocks on archived problems unless `reopen` / `--reopen`. |
| `archive` / `unarchive` | `archive P#` / `unarchive P#` | Hide or restore a problem in default briefings. |
| `merge` | `merge SRC DST` | Merge duplicate problems chronologically and record alias `SRC -> DST`. |
| `import` | `import <file\|-> [--dry-run] [--archive-resolved] [--json]` | Atomically validate, deduplicate, and bulk-import problems and attempts. |
| `summary` | `summary [--tag t] [--budget N]` | Print the SIM briefing of evaluated problems (all in full within budget, or a 1-line index of all visible problems when over budget). |
| `show` | `show P# [P# ...] [--json]` | Print full attempt history, files, evidence paths, and optional provenance for one or more problems (`id` also accepts `"P1,P3"`). |
| `find` | `find [query] [--tag] [--verdict] [--include-archived] [--json]` | Search problems and attempts (CLI exits `1` when nothing matches). |
| `check_tools` | `check-tools [--staged] [--promote] [--json] [--strict]` | Verify scripts in `tools_dir` have valid `SKILL.md` frontmatter and report pending/orphan drafts in `.sim/skill-drafts/` (`--staged` checks only staged files; `--promote` validates and promotes finalized drafts into `<skills_dir>/<name>/SKILL.md` under `.sim/.lock`). |
| `install_git_hook` | `install-git-hook` | Idempotently insert the staged tool check into `.git/hooks/pre-commit`, preserving existing shell hooks. |
| `sync` | `sync` | Re-render managed `<!-- SIM:START --> ... <!-- SIM:END -->` pointer blocks across configured `sync_targets` and warn if instruction files exceed ~24 KB or ~20k aggregate tokens. |

Attempt verdicts: `falsified` (`✗`, default `reverted: true`), `partial` (`◐`), `fixed` (`✓`), and `regressed` (`↺`). `cwd` is required in MCP (`required: ["action", "cwd"]`); in DSH, `cwd` is optional and defaults to the active session workspace automatically (on CLI calls, pass `-C <dir>` or run inside the project).

---

## 10. Verification & Test Suite (`pnpm test`)

- **Zero runtime dependencies:** `package.json` has no `dependencies`; built `dist/*.js` files import only `node:*` built-ins and local `./` modules.
- **Plugin manifest validation:** `agy plugin validate --strict .` passes with 0 errors and 0 warnings (`skills: 1`, `mcpServers: 1`).
- **Automated tests (`pnpm run typecheck && pnpm test`):** Runs TypeScript typechecking, rebuilds `dist/`, and executes the Node.js built-in test suite across unit, concurrency, integration, and packaging coverage:
  - Ledger CRUD, archiving/`--reopen`, dedup/merge/aliases, bulk `import`, `summary` all-full vs. 1-line index + `tags` filtering, and multi-ID `show` (`tests/ledger.test.ts`, `tests/import.test.ts`).
  - Multi-process `.sim/.lock` contention, stale-lock recovery, and timeouts (`tests/lock.test.ts`).
  - `tools/` → `SKILL.md` discovery, frontmatter validation, `--staged` filtering, fenced sync, instruction-file size warnings, VCS modes, and real `git commit` `pre-commit` hook E2E (`tests/tool-gate.test.ts`, `tests/sync.test.ts`).
  - End-to-end CLI workflows, stdio MCP JSON-RPC protocol & action validation, prompt-cache invariance of `AGENTS.md`, Cordis/DSH `apply(ctx)`, and plugin packaging (`tests/cli-e2e.test.ts`, `tests/mcp.test.ts`, `tests/packaging.test.ts`).
