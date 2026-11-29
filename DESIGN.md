# `sim-harness`: Portable SIM Ledger & Tool-Skill Gate (v1)

> **Inspired by:** Self-Improvement Memory (SIM) from Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026) — distilled for **human-in-the-loop**, multi-session, and multi-agent engineering across any coding-agent harness.

## 1. Purpose & Design Philosophy

Long-running engineering projects fail in two recurring ways across sessions and parallel agents:
1. **Repeating falsified attempts & regressing past fixes:** Chronological Git history quickly grows too large to navigate, and fresh agents rarely pull history before retrying dead ends.
2. **Rebuilding duplicate helper tools:** Agents write ad-hoc inspection, capture, or diff scripts without documenting them as discoverable skills, so later agents rebuild the same tools.

`sim-harness` solves both with **zero runtime dependencies, zero automated LLM outer loop, and minimal surface area**:
- **Evaluated evidence only:** SIM is *not* a TODO or issue tracker. Entries are created only when an attempt has actually been tested (`verdict`: `falsified | partial | fixed | regressed`), specifically to prevent **repetition** and **regression**.
- **Problem model without arbitrary `status`:** Matching arXiv:2611.18856, problems carry only `archived: boolean` (default `false`) toggled explicitly via `sim archive P#` / `sim unarchive P#`. Logging against an archived problem fails with a clear hint unless `--reopen` is passed. All non-archived problems rank equally in briefings by `--focus` → `--tag` → most recently updated (`updated_at`), displaying verdict counts (`2 falsified, 1 fixed`).
- **Cache-friendly pull-first briefing (`sim summary`) + optional size-capped push via peer instruction files:** `sim summary` prints the authoritative, uncapped SIM briefing + registered `tools/` index. The "run `sim summary` first" instruction travels on two channels: the `/sim` skill description and the first rule of a managed fenced block (`<!-- SIM:START --> ... <!-- SIM:END -->`) synced into peer targets (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, and/or `.agents/rules/`). Because editing always-on instruction files mid-session invalidates the LLM input prompt cache, `push_max_chars` defaults to `0` (a **100% static** pointer block with zero dynamic counts so writes never touch `AGENTS.md` after `sim init`); users can still opt into size-capped pushed snapshots via `--push-max-chars 6000` (and manual `sim sync` between sessions) (§6.1).
- **Adaptive Push-Index + Pull-Detail:** Small ledgers push in full; large ledgers never silently drop non-archived problems in `sim summary`—they expand top-ranked entries and compress remaining ones to 1-line index entries (`sim show P#` pulls full detail on demand).
- **Multi-agent file locking:** All mutating ledger and sync operations coordinate through `.sim/.lock` (with jittered retry, timeout, and race-safe stale-lock recovery) so parallel swarm/agent workers cannot clobber `next_id`, `ledger.json`, or synced instruction files.
- **Harness-agnostic staged tool gate:** Instead of harness-specific `Stop` hooks (which race when another agent is mid-edit in `tools/`), enforcement runs via `sim check-tools --staged` and an idempotent Git `pre-commit` hook (`sim install-git-hook`) that inspects only staged files under `tools_dir`.
- **Existing-project onboarding:** `sim import <batch.json> [--dry-run] [--archive-resolved]` and `/sim onboard` canonicalize existing repos' git history, notes, and scattered helper tools.

---

## 2. Flat Single-Root Repository Layout

One flat repository root installs cleanly across Antigravity, DSH/Cordis, pnpm/npm, and generic skill directories without nested adapter path traversal:

```text
sim-harness/
├── package.json              # pnpm, bin: { sim: ./dist/cli.js }, zero runtime deps, DSH/Cordis metadata
├── plugin.json               # Root Antigravity plugin manifest (strict allowed top-level fields)
├── cordis.patch.yml          # DSH / Cordis bundle composition patch
├── tsconfig.json             # Compiles src/ -> dist/ (clean zero-dependency ESM + .d.ts)
├── tsconfig.test.json        # Compiles tests/ -> .test-dist/ for pnpm test
├── DESIGN.md                 # This specification
├── README.md                 # Multi-harness install & CLI quickstart
├── skills/
│   └── sim/
│       └── SKILL.md          # Canonical open-standard /sim skill (init, onboard, log, check)
├── src/                      # Zero-runtime-dependency TypeScript (Node.js 20+ built-ins only)
│   ├── index.ts              # Public library exports + Cordis/DSH apply() entry
│   ├── config.ts             # .sim/config.json load/validate/write, atomicWrite, .sim/.lock
│   ├── ledger.ts             # Evaluated-only ledger CRUD, archive/--reopen, dedup/merge/aliases, ruled_out, import, summary
│   ├── tool-gate.ts          # tools_dir <-> skills_dir/<name>/SKILL.md check, --staged git diff filter, YAML frontmatter
│   ├── sync.ts               # Fenced/standalone sync, neutral 24KB/20k-token warnings, VCS mode, install-git-hook
│   └── cli.ts                # Unified `sim` CLI (#!/usr/bin/env node)
├── dist/                     # Pre-built zero-dependency ESM output (rebuilt on `prepare`)
└── tests/
    ├── helpers.ts
    ├── ledger.test.ts
    ├── import.test.ts
    ├── lock.test.ts
    ├── tool-gate.test.ts
    ├── sync.test.ts
    ├── cli-e2e.test.ts
    ├── packaging.test.ts
    └── fixtures/
        └── toy_project/      # Minimal fixture for E2E CLI tests
```

### Root `plugin.json` Contract
Uses only strict top-level manifest keys validated by `agy plugin validate --strict .`:
- `name`: `"sim-harness"`
- `displayName`: `"SIM Harness"`
- `description`: concise harness-neutral description
- `version`: `"1.0.0"`
- `suggestedPrompts`: up to 3 entries (`/sim init` / `/sim onboard`, `/sim log`, `/sim check`)

### Root `package.json` & DSH/Cordis Contract
- `"type": "module"`, `"bin": { "sim": "./dist/cli.js" }`, zero runtime `"dependencies"`.
- `"dsh": { "bundle": { "patch": "./cordis.patch.yml" }, "skills": ["./skills"] }` and `"cordis": { "plugin": "./dist/index.js" }` so `dsh plugin add github:<owner>/sim-harness` and `pnpm add -g` work from the same repo root.

---

## 3. Interactive Project Adaptation (`/sim init`)

Running `/sim init` (or `sim init -i` / flag-based `sim init`) walks through 4 brief questions and writes `.sim/config.json` + `.sim/ledger.json` + synced instruction targets:

1. **Optional metadata fields:** Project-specific `meta` keys (e.g. `reference`, `repro`, `metric`, `phase`) — default `[]`.
2. **Tools & skills convention:**
   - `tools_dir` (default `"tools"`, or `""` to disable),
   - `skills_dir` (default `".agents/skills"`),
   - `tool_gate_mode`: `"enforce"`, `"warn"`, or `"off"`.
3. **Summary & auto-sync settings:**
   - `summary_budget_chars`: soft budget (default `3500`) switching from full push to adaptive Push-Index + Pull-Detail compression,
   - `push_max_chars`: **hard** cap (default `0` = 100% static pull-only pointer that preserves the LLM prompt cache across writes; set e.g. `6000` to opt into size-capped pushed snapshots, optionally with `--no-auto-sync` and manual `sim sync` between sessions),
   - `auto_sync_on_write`: `true` (default — runs sync on `log`, `rule-out`, `archive`, `unarchive`, `merge`, `import`, or `sync`; under default `push_max_chars: 0` the managed block is static so targets stay strictly `"unchanged"` with zero disk writes after `sim init`).
4. **VCS & peer sync targets:**
   - `vcs_mode`: `"tracked"` (commit `.sim/`, default) or `"local"` (adds `.sim/` to `.git/info/exclude`, never touching `.gitignore`).
   - `sync_targets`: peer instruction targets (`AGENTS.md:fenced` default; `CLAUDE.md:fenced`, `GEMINI.md:fenced`, `.agents/rules/sim-harness.md:standalone`).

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
    └── skills/<tool>/SKILL.md       # Open-standard SKILL.md for every registered tool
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
      "name": "Reflection pass output inverted and dark on case_04",
      "archived": false,
      "tags": ["vulkan", "reflections"],
      "meta": {
        "reference": "refs/case_04.png"
      },
      "ruled_out": [
        "Projection Y-flip in reflection_pass.cpp (inverted geometry; brightness unchanged)"
      ],
      "opened_at": "2026-11-28T15:10:00Z",
      "updated_at": "2026-11-28T15:10:00Z",
      "attempts": [
        {
          "attempt": 1,
          "hypothesis": "Vulkan viewport Y-flip missing in reflection pass",
          "change": "Flipped projection Y in src/render/reflection_pass.cpp",
          "predicted": "Reflections match reference orientation",
          "observed": "Geometry inverted upside-down; darkness unchanged",
          "verdict": "falsified",
          "reverted": true,
          "files": ["src/render/reflection_pass.cpp"],
          "evidence": ["captures/p1_a1_diff.png"],
          "harness": "dsh",
          "model": "deepseek-v4.1-flash-1017",
          "timestamp": "2026-11-28T15:10:00Z"
        }
      ]
    }
  ]
}
```

### Ledger Invariants
1. **No unattempted entries:** A problem `P#` is created only by `sim log` or `sim import` with at least one evaluated attempt.
2. **Explicit archiving (`archived: boolean`):** There is no `status` field. Non-archived problems remain visible with their verdict counts until explicitly archived via `sim archive P#` (restored via `sim unarchive P#`). Logging against an archived problem fails with a clear hint unless `--reopen` is passed.
3. **Concise by construction:** `hypothesis`, `change`, `predicted`, and `observed` are short 1–2 sentence summaries (soft warning > 280 chars). Raw logs/diffs/captures live as path pointers in `evidence[]`.
4. **Distilled `ruled_out[]` rollups:** `sim rule-out P# "..."` records 1-line dead ends and marks prior falsified attempts as `distilled: true` so briefings stay compact while newer falsified attempts stay visible and full `attempts[]` remain intact for `sim show P#`.
5. **Deterministic dedup & `aliases`:** Logging or importing a normalized duplicate name reuses the existing `P#`. `sim merge P4 P1` merges attempts chronologically and maps `"P4": "P1"` in `aliases`.
6. **Optional audit provenance:** `harness` and `model` are strictly optional free-form strings (never required, omitted from compact briefings, shown in `sim show`).
7. **Advisory multi-agent locking (`.sim/.lock`):** All mutating operations (`init`, `log`, `rule-out`, `archive`, `unarchive`, `merge`, `import`, `sync`, and syncing `check-tools`) acquire `.sim/.lock` with atomic `O_CREAT | O_EXCL`, jittered retry, timeout, and race-safe stale-lock recovery (dead local PID or expired mtime/age).

---

## 6. Agent-First Briefing: Pulled via `sim summary`, Static Pointer (or Optional Snapshot) in Instruction Files

All non-archived problems are ranked equally by:
1. `--focus P#` (in requested order; focused archived problems are included),
2. `--tag <t>` match,
3. most recently updated (`updated_at` descending),
4. highest `P#` ID descending.

Each header bracket shows `[tags | meta | verdict counts]` (plus `archived` if archived), e.g.:
`- **P1** [vulkan, reflections | reference=refs/case_04.png | 2 falsified, 1 fixed]: Reflection pass output inverted and dark on case_04`

- **Within `summary_budget_chars`:** Full push of every non-archived problem + registered tools.
- **Over `summary_budget_chars`:** Push-Index + Pull-Detail. Top-ranked problems expand (capped to their 5 most recent non-distilled attempts); every remaining non-archived problem becomes a 1-line index entry (`-> sim show P#`).
- **Static pointer mode (`push_max_chars: 0`, default):** Renders a **100% static** block containing only the title + rules leading with `PULL_RULE` ("Run `sim summary` first"), with **no** problem/tool entries and **no** dynamic `+N more problem(s)` or `+M more tool(s)` counts. After `sim init`, `syncTarget` is strictly `"unchanged"` on `sim log`, `sim rule-out`, `sim archive`, `sim unarchive`, `sim merge`, `sim import`, and tool additions — never rewriting `AGENTS.md` or changing its mtime.
- **Opt-in pushed snapshot (`push_max_chars > 0`, e.g. `--push-max-chars 6000`):** Leads with `PULL_RULE` ("Run `sim summary` first") and enforces a hard character cap, sacrificing detail before coverage (expanded entries → lowest-priority index lines → tool lines) with explicit `+N more ... run sim summary` counts. Pair with `--no-auto-sync` and manual `sim sync` between sessions if you want snapshots without mid-session prompt-cache invalidation.

### 6.1 Prompt-Cache Preservation & Harness-Neutral Instruction-File Limits

Any edit to always-on instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.agents/rules/*.md`) invalidates the LLM input prompt cache for the rest of the session. In addition, coding-agent harnesses commonly truncate individual instruction files beyond **24 KB (24,000 bytes)** and truncate or demote aggregate always-on instruction files beyond **~20,000 tokens** to file path pointers.

1. `push_max_chars: 0` (the default) writes a tiny, 100% static pointer block once during `sim init`, keeping instruction files byte-identical across all ledger and tool updates so prompt caches stay warm and files stay well below size limits. Opt-in `push_max_chars > 0` caps sim-harness's share when pushed snapshots are desired.
2. The `/sim` skill's `description` carries the "run `sim summary` at the start of a task" rule independently of instruction-file budgets.
3. `sim init`, `sim sync`, and auto-syncing writes that modify a target warn on stderr whenever any sync target exceeds 24,000 bytes (UTF-8 byte length) or deduplicated always-on instruction files exceed ~20,000 tokens (estimated at 4 chars/token; symlink peers like `CLAUDE.md -> AGENTS.md` are counted once, and `manual`/`glob`-triggered rules are excluded).

---

## 7. Staged Git `pre-commit` Tool Gate

Instead of a harness-specific `Stop` hook (which causes multi-agent workspace races when another agent has an unfinished script in `tools/`), enforcement is harness-agnostic and staged-only:
- `sim check-tools --staged` inspects only staged entries under `tools_dir` via `git diff --cached --name-only -z --diff-filter=ACMR --relative -- <tools_dir>`. Unstaged WIP scripts in `tools/` never block unrelated commits, and `--staged` skips auto-sync so commits never dirty instruction files.
- `sim install-git-hook` idempotently inserts a fenced `# SIM:PRE-COMMIT:START ... # SIM:PRE-COMMIT:END` block running `sim check-tools --staged --strict` into the repository's `pre-commit` hook (worktree- and `core.hooksPath`-aware), preserving all existing hook contents and ensuring the executable bit is set.

---

## 8. Existing-Project Canonicalization (`sim import` & `/sim onboard`)

- `sim import <batch.json | -> [--dry-run] [--archive-resolved] [--json]`:
  - Atomically validates the entire batch on an in-memory clone before writing anything (any invalid problem or unevaluated attempt fails with exit code 2 and zero disk changes).
  - Deduplicates problems by normalized name (or resolves existing `id`/aliases), deduplicates identical attempts and `ruled_out[]` entries, sorts chronologically, and renumbers attempts.
  - `--dry-run` validates and reports counts without modifying disk or syncing.
  - `--archive-resolved` marks imported problems whose latest attempt has `verdict === "fixed"` as `archived: true`.
  - Runs under `.sim/.lock` and auto-syncs configured targets.
- `/sim onboard` in `skills/sim/SKILL.md` guides agents through mining git history, notes, and scattered helper scripts, presenting a reviewable batch (`--dry-run`) + duplicate-tool report to the user, importing via `sim import`, and generating missing `SKILL.md` files for surviving tools.

---

## 9. Verification & Test Suite (`pnpm test`)

- Zero runtime dependencies (`package.json` has no `dependencies`; `dist/*.js` imports only `node:*` and local `./` modules).
- `agy plugin validate --strict .` passes with 0 errors and 0 warnings.
- Node.js built-in test runner (`pnpm test`) covers:
  - `tests/ledger.test.ts`: evaluated-only creation, archive/unarchive, archive protection & `--reopen`, equal ranking (`--focus` → `--tag` → `updated_at`), verdict counts, `ruled_out` rollups, `merge`/aliases, Push-Index + Pull-Detail compression, static `maxChars: 0` pointer, and `push_max_chars > 0` cap invariants.
  - `tests/import.test.ts`: atomic validation, dedup across existing + batch items, `--dry-run`, `--archive-resolved`, auto-sync.
  - `tests/lock.test.ts`: parallel-process `sim log` concurrency (verifying zero lost updates, contiguous `P1..PN`, intact `AGENTS.md`), stale-lock recovery (dead PID and expired mtime), and lock timeout behavior.
  - `tests/tool-gate.test.ts`: script/package discovery, YAML frontmatter variants, `--staged` filtering (unstaged WIP ignored, staged undocumented fails, staged documented passes, deleted tools ignored).
  - `tests/sync.test.ts`: fenced & standalone sync, prose/CRLF/symlink preservation, neutral 24KB/20k-token warnings, VCS `local`/`tracked`, and `install-git-hook` preservation + idempotency + real `git commit` E2E test.
  - `tests/cli-e2e.test.ts`: full workflow on `tests/fixtures/toy_project/`, cache-friendly default `push_max_chars: 0` invariance (byte-identical `AGENTS.md` with zero mtime change across `log`, `rule-out`, `archive`, `import`, and tool changes), interactive init, error handling, merge/aliases, oversized file warnings.
  - `tests/packaging.test.ts`: `plugin.json`, `package.json` zero-runtime-deps & DSH/Cordis metadata, `cordis.patch.yml`, `dist/cli.js` executable & zero third-party imports, `skills/sim/SKILL.md` validation, and `agy plugin validate --strict .`.
