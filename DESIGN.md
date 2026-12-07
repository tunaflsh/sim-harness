# `sim-harness`: Portable SIM Ledger & Tool-Skill Gate (v1)

> **Inspired by:** Self-Improvement Memory (SIM) from Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026) — distilled for **human-in-the-loop**, multi-session, and multi-agent engineering across any coding-agent harness.

## 1. Purpose & Design Philosophy

Long-running engineering projects fail in two recurring ways across sessions and parallel agents:
1. **Repeating falsified attempts & regressing past fixes:** Chronological Git history quickly grows too large to navigate, and fresh agents rarely pull history before retrying dead ends.
2. **Rebuilding duplicate helper tools:** Agents write ad-hoc inspection, capture, or diff scripts without documenting them as discoverable skills, so later agents rebuild the same tools.

`sim-harness` solves both with **zero runtime dependencies and minimal surface area**:
- **Evaluated evidence only:** Entries are created only when an attempt has actually been tested (`what`, `observed`, `verdict`: `falsified | partial | fixed | regressed`, optional `predicted`), specifically to prevent **repetition** and **regression**. `falsified` attempts default `reverted: true` (with `--no-reverted` / `reverted: false` opt-out); other verdicts default `reverted: false` (with `--reverted` opt-in).
- **Native single-tool MCP server + CLI surface:** `src/mcp.ts` (`dist/mcp.js`) implements a zero-dependency JSON-RPC 2.0 stdio MCP server exposing one compact tool named `sim` (12 actions + explicit `cwd`, with `init` options grouped under `config` to keep always-loaded schema overhead low). Agents prefer calling `sim` natively when available (falling back to `sim` CLI or `node <plugin-root>/dist/cli.js`); the CLI remains the human + Git `pre-commit` surface. In DSH/Cordis, `src/index.ts` registers the `/sim` skill (`ctx.skills.registerProvider`) and the native `sim` tool (`ctx.tools.register`, resolving workspace `cwd` via `ctx.get("workingDirectory")`).
- **Explicit archiving (`archived: boolean`):** Matching arXiv:2611.18856, problems stay visible with their verdict counts (`2 falsified, 1 fixed`) until explicitly archived via `archive` (restored via `unarchive`). Logging against an archived problem fails with a clear hint unless `reopen` / `--reopen` is passed.
- **Cache-friendly pull-first briefing (`summary`) + static pointer in peer instruction files:** `summary` prints the SIM briefing of evaluated problems. The "pull the SIM briefing first" instruction travels on two channels: the `/sim` skill description and `PULL_RULE` in the managed fenced block (`<!-- SIM:START --> ... <!-- SIM:END -->`) synced into peer instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`). Because editing always-on instruction files mid-session invalidates the LLM input prompt cache, the synced block is a **100% static** pointer written on `init`/`sync`—ledger writes and tool checks never modify instruction files (§6.1).
- **Predictable all-full or 1-line index (`summary_budget_chars: 16000`):** Paper-sized SIMs (~10–15 problems, ~4k tokens) render in full; when the full briefing exceeds `summary_budget_chars`, `summary` renders every visible problem as a 1-line index entry (`-> sim show P#`) so agents can pull one or more full histories in a single `show` call or filter by `tags` / `find`.
- **Multi-agent file locking:** All mutating operations across MCP, DSH, and CLI coordinate through `.sim/.lock` (with jittered retry, timeout, and race-safe stale-lock recovery) so parallel swarm/agent workers cannot clobber `next_id`, `ledger.json`, or synced instruction files.
- **Harness-agnostic staged tool gate:** `check_tools` and the staged Git `pre-commit` hook (`install_git_hook` / `sim install-git-hook`) own the `tools/` → `SKILL.md` gate. The hook embeds the bundled `dist/cli.js` fallback and inspects only staged files under `tools_dir`, so unstaged work-in-progress scripts never block unrelated commits across parallel agents; `init` also runs a read-only `checkTools` pass and emits a non-fatal warning if existing scripts lack valid `SKILL.md` docs.
- **Setup & onboarding:** `/sim init` configures `.sim/` and runs a read-only onboarding audit backed by `import` (`sim import <batch.json> [--dry-run] [--archive-resolved]`) and `check_tools` to canonicalize existing repos' git history, notes, and scattered helper tools.

---

## 2. Flat Single-Root Repository Layout

A single flat repository root installs directly across Antigravity, DSH/Cordis, pnpm/npm, and generic skill/MCP directories:

```text
sim-harness/
├── package.json              # pnpm, bin: { sim: ./dist/cli.js }, zero runtime deps, DSH/Cordis metadata
├── plugin.json               # Root Antigravity plugin manifest (strict allowed top-level fields)
├── mcp_config.json           # Root Antigravity MCP server declaration ("sim-harness" -> ${PLUGIN_ROOT}/dist/mcp.js)
├── cordis.patch.yml          # DSH / Cordis bundle composition patch
├── tsconfig.json             # Compiles src/ -> dist/ (clean zero-dependency ESM + .d.ts)
├── tsconfig.test.json        # Compiles tests/ -> .test-dist/ for pnpm test
├── DESIGN.md                 # This specification
├── README.md                 # Multi-harness install, MCP & CLI quickstart
├── skills/
│   └── sim/
│       └── SKILL.md          # Canonical open-standard /sim skill (init, log, check)
├── src/                      # Zero-runtime-dependency TypeScript (Node.js 20+ built-ins only)
│   ├── index.ts              # Public library exports + Cordis/DSH apply() (skills, tools)
│   ├── config.ts             # .sim/config.json load/validate/write, atomicWrite, .sim/.lock
│   ├── ledger.ts             # Evaluated-only ledger CRUD, archive/--reopen, dedup/merge/aliases, import, summary
│   ├── tool-gate.ts          # tools_dir <-> skills_dir/<name>/SKILL.md check, --staged git diff filter, YAML frontmatter
│   ├── sync.ts               # Fenced sync, instruction-file size warnings, VCS mode, install-git-hook
│   ├── cli.ts                # Unified `sim` CLI (#!/usr/bin/env node)
│   └── mcp.ts                # Single-tool (`sim`) zero-dependency stdio MCP server (#!/usr/bin/env node)
├── dist/                     # Pre-built zero-dependency ESM output (rebuilt on `prepare`)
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

### Root `plugin.json` & `mcp_config.json` Contract
- `plugin.json` uses only strict top-level manifest keys validated by `agy plugin validate --strict .`:
  `name`, `displayName`, `description`, `version` (`"1.0.0"`), `suggestedPrompts` (up to 3 entries).
- `mcp_config.json` declares the `"sim-harness"` stdio server invoking `node` on `${PLUGIN_ROOT}/dist/mcp.js`, validated with zero warnings by `agy plugin validate --strict .`.

### Root `package.json` & DSH/Cordis Contract
- `"type": "module"`, `"bin": { "sim": "./dist/cli.js" }`, zero runtime `"dependencies"`, `"files"` includes `"mcp_config.json"`.
- `"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }` and `"exports"` exposing `"."`, `"./cordis.patch.yml"`, and `"./package.json"` so `dsh plugin add github:<owner>/sim-harness` and `pnpm add -g` work from the same repo root.
- `src/index.ts` exports `inject = ["skills", "tools"]` and `apply(ctx)`, registering the bundled `/sim` skill via `ctx.skills.registerProvider(...)` and the native `sim` tool via `ctx.tools.register(...)` (resolving session workspace `cwd` via `ctx.get("workingDirectory")`).

---

## 3. Interactive Project Adaptation (`/sim init`)

Running `/sim init` (or `sim init -i` / flag-based `sim init` / MCP `action: "init"`) walks through 4 brief questions and writes `.sim/config.json` + `.sim/ledger.json` + synced instruction targets:

1. **Optional metadata fields:** Project-specific `meta` keys (e.g. `reference`, `repro`, `metric`, `phase`) — default `[]`.
2. **Tools & skills convention:**
   - `tools_dir` (default `"tools"`, or `""` to disable),
   - `skills_dir` (default `".agents/skills"`),
   - `tool_gate_mode`: `"enforce"`, `"warn"`, or `"off"`.
3. **Summary budget:**
   - `summary_budget_chars`: char budget (default `16000`, ~4k tokens) before `summary` switches from full entries to a 1-line index of all visible problems.
4. **VCS & peer sync targets:**
   - `vcs_mode`: `"tracked"` (commit `.sim/`, default) or `"local"` (adds `.sim/` to `.git/info/exclude`, never touching `.gitignore`).
   - `sync_targets`: relative instruction file paths (`["AGENTS.md"]` default; also e.g. `"CLAUDE.md"`, `"GEMINI.md"`), each updated via fenced `<!-- SIM:START --> ... <!-- SIM:END -->` blocks.

After syncing targets, `init` runs a read-only `checkTools` check and emits a non-fatal warning if `tools_dir` already contains undocumented scripts. In agent sessions, `/sim init` follows up with a read-only onboarding audit (§8) and presents a reviewable import + tool-documentation plan when existing history or undocumented scripts are found.

---

## 4. Target Project Files

```text
<project>/
├── .sim/
│   ├── config.json                  # Project-tailored settings
│   ├── ledger.json                  # Evaluated-only SIM ledger
│   └── .lock                        # Transient advisory lockfile during mutating operations
├── AGENTS.md                        # Peer instruction file(s): AGENTS.md / CLAUDE.md / GEMINI.md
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
      "meta": {
        "repro": "pytest tests/test_pool.py"
      },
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
4. **Ergonomic `reverted` defaults:** `verdict === "falsified"` defaults `reverted: true` (opt out via `reverted: false` / `--no-reverted`); `partial`, `fixed`, and `regressed` default `reverted: false` (opt in via `reverted: true` / `--reverted`).
5. **Deterministic dedup & `aliases`:** Logging or importing a normalized duplicate name reuses the existing `P#`. `merge P4 P1` merges attempts chronologically and maps `"P4": "P1"` in `aliases`.
6. **Optional audit provenance:** `harness` and `model` are optional free-form strings (omitted from compact briefings, shown in `show`).
7. **Advisory multi-agent locking (`.sim/.lock`):** All mutating operations across MCP, DSH, and CLI (`init`, `log`, `archive`, `unarchive`, `merge`, `import`, `sync`, and `install_git_hook`) acquire `.sim/.lock` with atomic `O_CREAT | O_EXCL`, jittered retry, timeout, and race-safe stale-lock recovery (dead local PID or expired mtime/age).

---

## 6. Agent-First Briefing: Pulled via `sim` MCP / `sim summary`, Static Pointer in Instruction Files

`summary` prints the SIM briefing of non-archived evaluated problems:
- **Tag filtering:** When `tags` / `--tag` is passed, visible problems are filtered to non-archived problems matching any requested tag (case-insensitive).
- **Deterministic ordering:** Visible problems are sorted by `updated_at` descending, then `P#` ID descending.
- **Header brackets:** Each problem line shows `[tags | meta | verdict counts]` (plus `archived` in `show`/`find`), e.g.:
  `- **P1** [db, concurrency | repro=pytest tests/test_pool.py | 2 falsified, 1 fixed]: Connection pool deadlocks under concurrent reconnects`
- **All-full or all-1-line index:**
  - If rendering all visible problems in full fits within `budget` (`options.budget ?? cfg.summary_budget_chars ?? 16000`), `summary` renders every visible problem in full.
  - If it exceeds `budget`, `summary` renders every visible problem as a 1-line index entry (`-> sim show P#`) preceded by a brief note explaining that full output exceeded the budget and suggesting `show` (which accepts multiple IDs in one call: `sim show P1 P3` / `sim show P1,P3` or MCP `id: "P1,P3"`) or filtering with `tags` / `find`.
- **Static pointer block (`renderStaticPointer`):** Synced instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) hold a 100% static fenced block containing only the title and operating rules leading with `PULL_RULE` ("Pull the SIM briefing first"). After `init`, ledger writes and tool checks never touch instruction files, and `sim sync` returns `"unchanged"` unless config/targets changed.

### 6.1 Prompt-Cache Preservation & Instruction-File Size Limits

Editing always-on instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) or hot-reloaded skill frontmatter mid-session invalidates the LLM input prompt cache for the rest of the session. In addition, coding-agent harnesses commonly truncate individual instruction files beyond **24 KB (24,000 bytes)** and truncate or demote aggregate always-on instruction files beyond **~20,000 tokens** to file path pointers.

1. **Static synced instruction blocks:** Synced blocks are written as a tiny, 100% static pointer on `init` (and refreshed on `sync`), keeping instruction files byte-identical across all ledger and tool updates so prompt caches stay warm and files stay well below size limits.
2. **Independent skill discovery:** The `/sim` skill's `description` carries the "pull the SIM briefing at the start of every task" rule independently of instruction-file budgets.
3. **Instruction-file size warnings:** `init` and `sync` warn whenever any sync target exceeds 24,000 bytes (UTF-8 byte length) or deduplicated peer instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, plus configured `sync_targets`) exceed ~20,000 tokens (estimated at 4 UTF-8 bytes/token; symlink peers like `CLAUDE.md -> AGENTS.md` are counted once).
4. **Deferred `SKILL.md` updates while developing tools:** Creating or editing `<skills_dir>/<name>/SKILL.md` mid-iteration while developing scripts in `tools/` can invalidate the LLM prefix cache on harnesses that hot-reload skills whenever `name`/`description` frontmatter changes:
   - **Single-agent or isolated-worktree worker:** Iterate on `tools/<name>` first, then write or update `<skills_dir>/<name>/SKILL.md` once right before committing or finishing (the staged `pre-commit` hook ensures nothing is forgotten).
   - **Shared-workspace multi-agent runs:** Workers leave `<skills_dir>/<name>/SKILL.md` untouched during active waves; the orchestrator runs `check_tools` and writes or updates `SKILL.md` at the wave boundary right before spawning the next wave of agents, so active workers keep warm caches, only the orchestrator absorbs one prefix miss, and next-wave agents boot with the skill already in their initial prefix.

---

## 7. Staged Git `pre-commit` Tool Gate

Tool-to-skill enforcement is harness-agnostic and staged-only so parallel work in `tools/` and deferred `SKILL.md` updates (§6.1) never interfere with unrelated commits:
- `sim check-tools --staged` is read-only and inspects only staged entries under `tools_dir` via `git diff --cached --name-only -z --diff-filter=ACMR --relative -- <tools_dir>`. Unstaged WIP scripts in `tools/` never block unrelated commits, and commits never dirty instruction files.
- `install_git_hook` / `sim install-git-hook` idempotently inserts a fenced `# SIM:PRE-COMMIT:START ... # SIM:PRE-COMMIT:END` block running `sim check-tools --staged --strict` (with embedded `dist/cli.js` fallback) right after the POSIX shell shebang (before any `exit`/`exec`) in the repository's `pre-commit` hook (worktree- and `core.hooksPath`-aware), preserving existing hook contents, ensuring the executable bit is set, and cleanly rejecting non-shell hooks.

---

## 8. Existing-Project Onboarding (`import` & `/sim init`)

- `sim import <batch.json | -> [--dry-run] [--archive-resolved] [--json]` (or MCP `action: "import"`):
  - Atomically validates the entire batch on an in-memory clone before writing anything (any invalid problem or unevaluated attempt fails with zero disk changes).
  - Deduplicates problems by normalized name (or resolves existing `id`/aliases), deduplicates identical attempts, defaults `reverted: true` for `falsified`, sorts chronologically, and renumbers attempts.
  - `dry_run` / `--dry-run` validates and reports counts without modifying disk.
  - `archive_resolved` / `--archive-resolved` marks imported problems whose latest attempt has `verdict === "fixed"` as `archived: true`.
  - Runs under `.sim/.lock`.
- `/sim init` in `skills/sim/SKILL.md` runs a read-only onboarding audit right after initializing (stopping immediately on empty repos), mining git history, notes, and scattered helper scripts, presenting a reviewable batch (`dry_run`) + duplicate/undocumented-tool report to the user, importing atomically after approval, generating missing `SKILL.md` files for surviving tools, and verifying with `check_tools`.

---

## 9. Verification & Test Suite (`pnpm test`)

- **Zero runtime dependencies:** `package.json` has no `dependencies`; built `dist/*.js` files import only `node:*` built-ins and local `./` modules.
- **Plugin manifest validation:** `agy plugin validate --strict .` passes with 0 errors and 0 warnings (`skills: 1`, `mcpServers: 1`).
- **Automated tests (`pnpm run typecheck && pnpm test`):** Runs TypeScript typechecking, rebuilds `dist/`, and executes the Node.js built-in test suite across unit, concurrency, integration, and packaging coverage:
  - Ledger CRUD, archiving/`--reopen`, dedup/merge/aliases, bulk `import`, `summary` all-full vs. 1-line index + `tags` filtering, and multi-ID `show` (`tests/ledger.test.ts`, `tests/import.test.ts`).
  - Multi-process `.sim/.lock` contention, stale-lock recovery, and timeouts (`tests/lock.test.ts`).
  - `tools/` → `SKILL.md` discovery, frontmatter validation, `--staged` filtering, fenced sync, instruction-file size warnings, VCS modes, and real `git commit` `pre-commit` hook E2E (`tests/tool-gate.test.ts`, `tests/sync.test.ts`).
  - End-to-end CLI workflows, stdio MCP JSON-RPC protocol & action validation, prompt-cache invariance of `AGENTS.md`, Cordis/DSH `apply(ctx)`, and plugin packaging (`tests/cli-e2e.test.ts`, `tests/mcp.test.ts`, `tests/packaging.test.ts`).
