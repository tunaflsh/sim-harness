# `sim-harness`: Portable SIM Ledger & Tool-Skill Gate (v1)

> **Inspired by:** Self-Improvement Memory (SIM) from Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026) — distilled for **human-in-the-loop**, multi-session, and multi-agent engineering across any coding-agent harness.

## 1. Purpose & Design Philosophy

Long-running engineering projects fail in two recurring ways across sessions and parallel agents:
1. **Repeating falsified attempts & regressing past fixes:** Chronological Git history quickly grows too large to navigate, and fresh agents rarely pull history before retrying dead ends.
2. **Rebuilding duplicate helper tools:** Agents write ad-hoc inspection, capture, or diff scripts without documenting them as discoverable skills, so later agents rebuild the same tools.

`sim-harness` solves both with **zero runtime dependencies, zero automated LLM outer loop, and minimal surface area**:
- **Evaluated evidence only (slim schema):** Entries are created only when an attempt has actually been tested (`what`, `observed`, `verdict`: `falsified | partial | fixed | regressed`, optional `predicted`), specifically to prevent **repetition** and **regression**. `falsified` attempts default `reverted: true` (with `--no-reverted` / `reverted: false` opt-out); other verdicts default `reverted: false` (with `--reverted` opt-in).
- **Native single-tool MCP server + CLI surface:** `src/mcp.ts` (`dist/mcp.js`) implements a zero-dependency JSON-RPC 2.0 stdio MCP server exposing one compact tool named `sim` (12 actions + explicit `cwd`, with `init` options grouped under `config` to keep always-loaded schema overhead low). Agents prefer calling `sim` natively when available (falling back to `sim` CLI or `node <plugin-root>/dist/cli.js`); the CLI remains the human + Git `pre-commit` surface. In DSH/Cordis, `src/index.ts` registers `/sim` skills (`ctx.skills`), the `sim` tool (`ctx.tools`, or `ctx.mcp` fallback), and interactive `/sim` slash commands (`ctx.commands`).
- **Explicit archiving (`archived: boolean`):** Matching arXiv:2611.18856, problems stay visible with their verdict counts (`2 falsified, 1 fixed`) until explicitly archived via `archive` (restored via `unarchive`). Logging against an archived problem fails with a clear hint unless `reopen` / `--reopen` is passed. All non-archived problems rank equally in briefings by `--focus` → `--tag` → most recently updated (`updated_at`).
- **Cache-friendly pull-first briefing (`summary`) + static pointer in peer instruction files:** `summary` prints the authoritative ledger-only SIM briefing (evaluated problems; reusable tools in `tools_dir` are already discovered natively via each tool's `<skills_dir>/<name>/SKILL.md`, avoiding duplicate context). The "pull the SIM briefing first" instruction travels on two channels: the `/sim` skill description and `PULL_RULE` in the managed fenced block (`<!-- SIM:START --> ... <!-- SIM:END -->`) synced into peer targets (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, and/or `.agents/rules/`). Because editing always-on instruction files mid-session invalidates the LLM input prompt cache, the synced block is always a **100% static** pointer written on `init`/`sync`—ledger writes and tool checks never modify instruction files (§6.1).
- **Adaptive Push-Index + Pull-Detail (`summary_budget_chars: 16000`):** Paper-sized SIMs (~10–15 problems, ~4k tokens) render in full; larger ledgers never silently drop non-archived problems—they expand top-ranked entries and compress remaining ones to 1-line index entries (`show P#` pulls full detail on demand).
- **Multi-agent file locking:** All mutating operations across MCP, DSH, and CLI coordinate through `.sim/.lock` (with jittered retry, timeout, and race-safe stale-lock recovery) so parallel swarm/agent workers cannot clobber `next_id`, `ledger.json`, or synced instruction files.
- **Harness-agnostic staged tool gate:** `check_tools` and the staged Git `pre-commit` hook (`install_git_hook` / `sim install-git-hook`) own the `tools/` → `SKILL.md` gate. The hook embeds the bundled `dist/cli.js` fallback and inspects only staged files under `tools_dir`, so unstaged work-in-progress scripts never block unrelated commits across parallel agents; `init` also runs a read-only `checkTools` pass and emits a non-fatal warning if existing scripts lack valid `SKILL.md` docs.
- **Unified setup & onboarding:** `/sim init` always pairs configuration with a read-only onboarding audit (stopping immediately on empty repos) backed by `import` (`sim import <batch.json> [--dry-run] [--archive-resolved]`) and `check_tools` to canonicalize existing repos' git history, notes, and scattered helper tools.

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
│   ├── index.ts              # Public library exports + Cordis/DSH apply() (skills, tools, commands, mcp)
│   ├── config.ts             # .sim/config.json load/validate/write, atomicWrite, .sim/.lock
│   ├── ledger.ts             # Evaluated-only ledger CRUD, archive/--reopen, dedup/merge/aliases, import, summary
│   ├── tool-gate.ts          # tools_dir <-> skills_dir/<name>/SKILL.md check, --staged git diff filter, YAML frontmatter
│   ├── sync.ts               # Fenced/standalone sync, neutral 24KB/20k-token warnings, VCS mode, install-git-hook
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
- `"dsh": { "bundle": { "patch": "./cordis.patch.yml" }, "skills": ["./skills"] }` and `"cordis": { "plugin": "./dist/index.js" }` so `dsh plugin add github:<owner>/sim-harness` and `pnpm add -g` work from the same repo root.
- `src/index.ts` exports optional Cordis service injection (`skills`, `tools`, `commands`, `mcp`) and registers `/sim` skills, the native `sim` tool, and the interactive `/sim` slash command on `ctx.commands`.

---

## 3. Interactive Project Adaptation (`/sim init`)

Running `/sim init` (or `sim init -i` / flag-based `sim init` / MCP `action: "init"`) walks through 4 brief questions and writes `.sim/config.json` + `.sim/ledger.json` + synced instruction targets:

1. **Optional metadata fields:** Project-specific `meta` keys (e.g. `reference`, `repro`, `metric`, `phase`) — default `[]`.
2. **Tools & skills convention:**
   - `tools_dir` (default `"tools"`, or `""` to disable),
   - `skills_dir` (default `".agents/skills"`),
   - `tool_gate_mode`: `"enforce"`, `"warn"`, or `"off"`.
3. **Summary budget:**
   - `summary_budget_chars`: soft budget (default `16000`, ~4k tokens) switching `summary` from full rendering to adaptive Push-Index + Pull-Detail compression.
4. **VCS & peer sync targets:**
   - `vcs_mode`: `"tracked"` (commit `.sim/`, default) or `"local"` (adds `.sim/` to `.git/info/exclude`, never touching `.gitignore`).
   - `sync_targets`: peer instruction targets (`AGENTS.md:fenced` default; `CLAUDE.md:fenced`, `GEMINI.md:fenced`, `.agents/rules/sim-harness.md:standalone`).

After syncing targets, `init` runs a read-only `checkTools` check and emits a non-fatal warning if `tools_dir` already contains undocumented scripts. In agent sessions, `/sim init` always follows up with a read-only onboarding audit (§8)—a quick no-op on empty repos, or a reviewable import + tool-documentation plan on existing repos.

---

## 4. Target Project Files

```text
<project>/
├── .sim/
│   ├── config.json                  # Project-tailored settings
│   ├── ledger.json                  # Evaluated-only SIM ledger
│   └── .lock                        # Transient advisory lockfile during mutating operations
├── AGENTS.md                        # Peer instruction file(s): AGENTS.md / CLAUDE.md / GEMINI.md / .agents/rules/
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
3. **Slim & concise by construction:** `what` (what was tried and why) and `observed` are required 1–2 sentence summaries; `predicted` is optional (all soft-warn > 280 chars). Raw logs, diffs, and traces live as path pointers in `evidence[]`.
4. **Ergonomic `reverted` defaults:** `verdict === "falsified"` defaults `reverted: true` (opt out via `reverted: false` / `--no-reverted`); `partial`, `fixed`, and `regressed` default `reverted: false` (opt in via `reverted: true` / `--reverted`).
5. **Deterministic dedup & `aliases`:** Logging or importing a normalized duplicate name reuses the existing `P#`. `merge P4 P1` merges attempts chronologically and maps `"P4": "P1"` in `aliases`.
6. **Optional audit provenance:** `harness` and `model` are strictly optional free-form strings (never required, omitted from compact briefings, shown in `show`).
7. **Advisory multi-agent locking (`.sim/.lock`):** All mutating operations across MCP, DSH, and CLI (`init`, `log`, `archive`, `unarchive`, `merge`, `import`, `sync`, and `install_git_hook`) acquire `.sim/.lock` with atomic `O_CREAT | O_EXCL`, jittered retry, timeout, and race-safe stale-lock recovery (dead local PID or expired mtime/age).

---

## 6. Agent-First Briefing: Pulled via `sim` MCP / `sim summary`, Static Pointer in Instruction Files

All non-archived problems are ranked equally by:
1. `focus` / `--focus P#` (in requested order; focused archived problems are included),
2. `tags` / `--tag <t>` match,
3. most recently updated (`updated_at` descending),
4. highest `P#` ID descending.

Each header bracket shows `[tags | meta | verdict counts]` (plus `archived` if archived), e.g.:
`- **P1** [db, concurrency | repro=pytest tests/test_pool.py | 2 falsified, 1 fixed]: Connection pool deadlocks under concurrent reconnects`

- **Within `summary_budget_chars` (default `16000`):** Full render of every non-archived problem (ledger-only; tools in `tools_dir` are exposed natively via their `SKILL.md` files).
- **Over `summary_budget_chars`:** Push-Index + Pull-Detail. Top-ranked problems expand (capped to their 5 most recent attempts); every remaining non-archived problem becomes a 1-line index entry (`-> sim show P#`).
- **Static pointer block (`renderStaticPointer`):** Synced instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.agents/rules/sim-harness.md`) always hold a 100% static block containing only the title and operating rules leading with `PULL_RULE` ("Pull the SIM briefing first"). After `init`, ledger writes and tool checks never touch instruction files, and `sim sync` returns `"unchanged"` unless config/targets changed.

### 6.1 Prompt-Cache Preservation & Harness-Neutral Instruction-File Limits

Any edit to always-on instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.agents/rules/*.md`) invalidates the LLM input prompt cache for the rest of the session. In addition, coding-agent harnesses commonly truncate individual instruction files beyond **24 KB (24,000 bytes)** and truncate or demote aggregate always-on instruction files beyond **~20,000 tokens** to file path pointers.

1. Synced instruction blocks are always a tiny, 100% static pointer written on `init` (and refreshed on `sync`), keeping instruction files byte-identical across all ledger and tool updates so prompt caches stay warm and files stay well below size limits.
2. The `/sim` skill's `description` carries the "pull the SIM briefing at the start of every task" rule independently of instruction-file budgets.
3. `init` and `sync` warn whenever any sync target exceeds 24,000 bytes (UTF-8 byte length) or deduplicated always-on instruction files exceed ~20,000 tokens (estimated at 4 UTF-8 bytes/token; symlink peers like `CLAUDE.md -> AGENTS.md` are counted once, and `manual`/`glob`-triggered rules are excluded).

---

## 7. Staged Git `pre-commit` Tool Gate

Tool-to-skill enforcement is harness-agnostic and staged-only so parallel work in `tools/` never interferes with unrelated commits:
- `sim check-tools --staged` is strictly read-only and inspects only staged entries under `tools_dir` via `git diff --cached --name-only -z --diff-filter=ACMR --relative -- <tools_dir>`. Unstaged WIP scripts in `tools/` never block unrelated commits, and commits never dirty instruction files.
- `install_git_hook` / `sim install-git-hook` idempotently inserts a fenced `# SIM:PRE-COMMIT:START ... # SIM:PRE-COMMIT:END` block running `sim check-tools --staged --strict` (with embedded `dist/cli.js` fallback) right after the POSIX shell shebang (before any `exit`/`exec`) in the repository's `pre-commit` hook (worktree- and `core.hooksPath`-aware), preserving existing hook contents, ensuring the executable bit is set, and cleanly rejecting non-shell hooks.

---

## 8. Existing-Project Onboarding (`import` & unified `/sim init`)

- `sim import <batch.json | -> [--dry-run] [--archive-resolved] [--json]` (or MCP `action: "import"`):
  - Atomically validates the entire batch on an in-memory clone before writing anything (any invalid problem or unevaluated attempt fails with zero disk changes).
  - Deduplicates problems by normalized name (or resolves existing `id`/aliases), deduplicates identical attempts, defaults `reverted: true` for `falsified`, sorts chronologically, and renumbers attempts.
  - `dry_run` / `--dry-run` validates and reports counts without modifying disk.
  - `archive_resolved` / `--archive-resolved` marks imported problems whose latest attempt has `verdict === "fixed"` as `archived: true`.
  - Runs under `.sim/.lock`.
- Unified `/sim init` in `skills/sim/SKILL.md` always runs a read-only onboarding audit right after initializing (stopping immediately on empty repos), mining git history, notes, and scattered helper scripts, presenting a reviewable batch (`dry_run`) + duplicate/undocumented-tool report to the user, importing atomically after approval, generating missing `SKILL.md` files for surviving tools, and verifying with `check_tools`.

---

## 9. Verification & Test Suite (`pnpm test`)

- Zero runtime dependencies (`package.json` has no `dependencies`; `dist/*.js` imports only `node:*` and local `./` modules).
- `agy plugin validate --strict .` passes with 0 errors and 0 warnings (reporting `skills 1`, `mcpServers 1`).
- Node.js built-in test runner (`pnpm test`) covers:
  - `tests/ledger.test.ts`: evaluated-only creation, `what`/`observed`/optional `predicted`, `reverted` defaults & overrides, archive/unarchive, archive protection & `--reopen`, equal ranking (`--focus` → `--tag` → `updated_at`), verdict counts, `merge`/aliases, `16000` default budget & Push-Index + Pull-Detail compression, and `renderStaticPointer` invariants.
  - `tests/import.test.ts`: atomic validation, dedup across existing + batch items, `reverted` defaults, `--dry-run`, `--archive-resolved`.
  - `tests/lock.test.ts`: parallel-process `sim log` concurrency (verifying zero lost updates, contiguous `P1..PN`, intact `ledger.json`), parallel-process `sim init` concurrency (verifying merged config and intact `AGENTS.md`), stale-lock recovery (dead PID and expired mtime), and lock timeout behavior.
  - `tests/tool-gate.test.ts`: script/package discovery, YAML frontmatter variants, `--staged` filtering.
  - `tests/sync.test.ts`: fenced & standalone sync, prose/CRLF/symlink preservation, neutral 24KB/20k-token warnings, VCS `local`/`tracked`, and `install-git-hook` preservation + idempotency + real `git commit` E2E test.
  - `tests/cli-e2e.test.ts`: full workflow on `tests/fixtures/toy_project/`, prompt-cache-safe static-pointer invariance across all writes/tools, `--no-reverted`, interactive init, error handling, merge/aliases, oversized file warnings.
  - `tests/mcp.test.ts`: spawning `dist/mcp.js` over stdio and exercising `initialize`, `notifications/initialized`, `tools/list`, `init` (`config`-grouped options + unknown/misplaced-key rejection), `log` (`falsified` default `reverted: true` + `reverted: false` override), `summary`, `show`, `find`, `archive`/`reopen`/`unarchive`, `merge`, `import`, `check_tools`, `install_git_hook` (verifying `dist/cli.js` fallback), `sync` via `cwd`, and `AGENTS.md` byte/mtime invariance across writes.
  - `tests/packaging.test.ts`: `plugin.json`, `mcp_config.json`, `package.json` zero-runtime-deps & DSH/Cordis metadata, `cordis.patch.yml`, `dist/cli.js` & `dist/mcp.js` executable & zero third-party imports, `skills/sim/SKILL.md` validation, Cordis/DSH `apply(ctx)` (`skills`, `tools`, `commands`, `mcp`), and `agy plugin validate --strict .`.
