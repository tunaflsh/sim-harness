# `sim-harness`: Portable Problem-Grouped SIM Ledger & Tool-Skill Gate

> **Inspired by:** Self-Improvement Memory (SIM) from Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026) — adapted for **human-in-the-loop** multi-session and multi-agent engineering across any agent harness.

## 1. Purpose & Design Philosophy

Long-running, open-ended engineering projects (porting engines/drivers, closing visual gaps against reference images, debugging systems/concurrency bugs, optimizing performance) fail in two predictable ways when agents work across sessions or subagents:

1. **Repeating falsified hypotheses:** Even when agents log everything into Git, chronological history quickly becomes too large and messy to navigate—and fresh agents rarely pull history before retrying dead ends.
2. **Rebuilding duplicate helper tools:** Agents build one-off inspection, capture, or diff scripts without registering them as discoverable skills, so the next agent builds the same tool again.

`sim-harness` solves both with **zero automated LLM outer loop and zero extra token burn**:
- **Push, don't just pull:** Maintains a compact, **problem-grouped SIM ledger** (`.sim/ledger.json`) and renders a tiny, scannable briefing (`summary`) that is pushed into agent context at session start (0 LLM tokens).
- **Falsified attempts are first-class:** Every entry records `hypothesis → experiment → predicted vs. observed → verdict` (`falsified | partial | fixed | regressed`) with **file pointers** to captures/logs/diffs—never raw blobs—so the ledger stays navigable forever.
- **Project-adaptable onboarding (`/sim init`):** Works like `/plan` or `/teamwork`'s scoping step—interviews you briefly to tailor problem types, evidence fields, tool directories, VCS tracking, and enforcement strictness to the concrete project.
- **Tool → `SKILL.md` enforcement:** A deterministic check (soft reminder or hard `Stop` gate) ensures every reusable tool in `tools/` gets a matching `.agents/skills/<tool>/SKILL.md` immediately.
- **Harness-portable:** Python 3.10+ stdlib core + thin adapters for **Antigravity**, **DSH (DeepSeek Harness)**, and any other harness that reads `AGENTS.md` / open `SKILL.md` (Claude Code, Codex CLI, Gemini CLI, Cursor, OpenCode, etc.). You remain the fast, cheap auditor.

---

## 2. Repository Layout

Lives at `/home/tunaflsh/sim-harness`.

```text
/home/tunaflsh/sim-harness/
├── DESIGN.md                        # This specification
├── README.md                        # User-facing quickstart
├── install.sh                       # Symlinks Antigravity plugin (+ prints DSH/generic setup)
├── core/                            # Zero-dependency Python 3.10+ stdlib engine
│   ├── __init__.py
│   ├── config.py                    # Loads/writes <project>/.sim/config.json (project-tailored settings)
│   ├── ledger.py                    # SIM ledger CRUD, deterministic merge/aliases, archive, compact summary renderer
│   ├── tool_gate.py                 # Deterministic check: tools/ scripts <-> .agents/skills/*/SKILL.md + ledger freshness
│   ├── sync.py                      # Manages fenced <!-- SIM:START --> ... <!-- SIM:END --> block in AGENTS.md / rules
│   └── sim_cli.py                   # Unified CLI usable by humans, Antigravity, DSH, and any other harness
├── adapters/
│   ├── antigravity/                 # Symlinked to ~/.gemini/config/plugins/sim-harness
│   │   ├── plugin.json              # Strict allowed top-level fields only
│   │   ├── hooks.json               # SessionStart (push briefing), PreInvocation (refresh/compaction), Stop (tool gate)
│   │   ├── hooks/
│   │   │   ├── session_start.py     # Strict no-op if .sim/ absent; injects compact briefing + falsified list
│   │   │   ├── pre_invocation.py    # Strict no-op if .sim/ absent; re-injects SIM after compaction, every N turns, or on ledger change
│   │   │   └── stop.py              # Strict no-op if .sim/ absent; runs tool_gate + optional ledger check
│   │   └── skills/
│   │       └── sim/SKILL.md         # /sim slash command (interactive init interview, log, summary, archive, check)
│   └── dsh/                         # DeepSeek Harness (Cordis) adapter
│       ├── package.json             # Cordis plugin (`dsh-plugin-sim-harness`)
│       ├── tsconfig.json
│       ├── src/index.ts             # Thin Cordis adapter calling core/sim_cli.py (isolated event bindings)
│       ├── skills/sim/SKILL.md      # Open-standard SKILL.md for DSH (and any other SKILL.md-compatible harness)
│       └── README.md
└── tests/
    ├── test_ledger.py
    ├── test_tool_gate.py
    ├── test_sync.py
    ├── test_antigravity_hooks.py
    ├── test_cli_e2e.py
    └── fixtures/
        └── toy_project/             # Minimal git repo exercising parity-bug + tool-registration workflows
```

### `adapters/antigravity/plugin.json` Contract
Use **only** Antigravity's supported top-level manifest keys:
- `name`: `"sim-harness"`
- `displayName`: `"SIM Harness"`
- `description`: `"Project-adaptable SIM hypothesis ledger and tool-to-skill enforcement across agent harnesses."`
- `version`: `"0.1.0"`
- `suggestedPrompts`:
  1. `"/sim init — tailor SIM ledger and tool rules for this project"`
  2. `"/sim summary — show open problems, falsified hypotheses, and registered tools"`
  3. `"/sim check — verify all project tools have SKILL.md docs"`

---

## 3. Interactive Project Adaptation (`/sim init`)

Just like `/plan` or `/teamwork` Phase 1, running `/sim init` in any project walks through **4 short tailoring questions** (or accepts a preset / flags in `sim_cli.py init`) before generating `.sim/config.json`, `.sim/ledger.json`, and synced instructions:

1. **Project archetype / problem schema** (preset or custom metadata keys):
   - `parity` (porting, migrations, rewrites, or reference-oracle parity—e.g., cross-OS graphics/driver ports, compiler/protocol migrations, golden-output matching): adds `reference` (oracle/spec/golden artifact pointer) and `phase` (e.g., `bring-up`, `parity`, `polish`).
   - `debugging` (systems/concurrency/runtime bugs): adds `repro` (command/test path) and `component`.
   - `optimization` (performance/benchmarks): adds `metric` and `baseline`.
   - `general` (default): minimal `tags[]` and `evidence[]` pointers.
2. **Tools & skills convention:**
   - `tools_dir` (default: `tools`, configurable to e.g. `scripts/dev` or disabled),
   - `skills_dir` (default: `.agents/skills`),
   - `tool_gate_mode`: `"enforce"` (blocks `Stop` until new tool has a `SKILL.md`), `"warn"` (prints a reminder), or `"off"`.
3. **Ledger push, compression & compaction-resilience settings:**
   - `push_on_session_start`: `true | false` (auto-inject compact summary on `SessionStart`),
   - `remind_every_n_invocations`: `int` (default `20`; `0` to disable) — periodic `PreInvocation` refresh so SIM survives context compaction and long-chat drift,
   - `remind_on_ledger_change`: `true | false` (default `true`) — re-push briefing when `.sim/ledger.json` was updated by another session or subagent,
   - `summary_budget_chars`: soft budget (default `3500` chars) governing when `summary` switches from **full push** to **push-index + pull-detail** adaptive compression (never silently dropping open problems),
   - `ledger_check_on_stop`: `"off" | "warn"` (optional gentle reminder to log falsified/tested hypotheses before wrapping up).
4. **VCS & harness sync:**
   - `vcs_mode`: `"tracked"` (default — commit `.sim/` in project Git so all agents/sessions/machines share it) or `"local"` (adds `.sim/` to `.git/info/exclude`, never touching `.gitignore`).
   - `sync_targets`: declarative map of where concise operating instructions are synced (e.g., `AGENTS.md` fenced block `<!-- SIM:START --> ... <!-- SIM:END -->`, `.agents/rules/sim-harness.md`, `CLAUDE.md` fenced block, etc.).

---

## 4. Target Project Files

```text
<project>/
├── .sim/
│   ├── config.json                  # Project-tailored settings from `/sim init`
│   └── ledger.json                  # Compact, problem-grouped SIM hypothesis ledger
├── AGENTS.md                        # Optional managed block (`<!-- SIM:START --> ... <!-- SIM:END -->`)
├── tools/                           # Reusable CLI-first project tools (usable by humans + all agents)
└── .agents/
    ├── rules/sim-harness.md         # Optional standalone rule file for Antigravity
    └── skills/<tool>/SKILL.md       # Open-standard SKILL.md for every registered tool
```

---

## 5. SIM Ledger Schema (`.sim/ledger.json`)

Compact, human-readable, and directly faithful to Appendix D of arXiv:2611.18856—adapted for general engineering/debugging hypotheses rather than only harness benchmarks:

```json
{
  "version": 1,
  "project": "my-port-project",
  "archetype": "parity",
  "next_id": 3,
  "aliases": {
    "P5": "P2"
  },
  "problems": [
    {
      "id": "P1",
      "name": "Output mismatch on reflection pass against reference case_04",
      "status": "open",
      "tags": ["vulkan", "reflections", "parity"],
      "meta": {
        "phase": "parity",
        "reference": "refs/case_04.png"
      },
      "ruled_out": [
        "Projection Y-flip in reflection_pass.cpp (inverted geometry; brightness unchanged)"
      ],
      "opened_at": "2026-11-28T14:00:00Z",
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

### Key Ledger Rules (Preventing "Unnavigable History" Syndrome)
1. **Strict conciseness:** `hypothesis`, `change`, `predicted`, and `observed` are short 1–2 sentence summaries (CLI warns or enforces configurable soft limits, e.g., 280 chars). Raw logs, diffs, and captures live as **path pointers** in `evidence[]`—never pasted inline.
2. **Distilled `ruled_out[]` rollups:** When a single problem accumulates many falsified attempts (e.g., 10+ unique hypotheses), `ruled_out[]` stores concise 1-line consolidated dead ends (updated via `sim rule-out P# "..."`) so `summary` renders compact bullets instead of 15 verbose paragraphs while raw `attempts[]` stay intact for `sim show P#`.
3. **Deterministic deduplication & merging (`aliases`):** Opening a problem with an identical normalized name merges deterministically into the existing ID. Explicit `merge P5 P2` collapses duplicates, preserves attempt history chronologically, and records `"P5": "P2"` in `aliases`.
4. **Explicit `verdict` + `reverted`:** Every attempt records `verdict` (`"falsified" | "partial" | "fixed" | "regressed"`) and whether the change was reverted—making dead ends immediately visible even when they aren't in `git blame`.
5. **Archive to stay lean (`status: "archived"`):** Resolved problems can be archived so they drop out of the default `summary` push briefing while remaining queryable via `show` / `find --include-archived`.
6. **Reusable across harnesses & models:** Each attempt tags `harness` and `model` as free-form strings (no hardcoded enum).

---

## 6. Agent-First Briefing & Adaptive Compression (`sim_cli.py summary`)

`summary` is designed **agent-first** (terse, structured, low-token, machine-scannable; humans can still read it effortlessly) and uses a **Push-Index + Pull-Detail** strategy rather than either blind dumping or pure retrieval:

- **Small ledger (fits within `summary_budget_chars`):** **Full push** (just like arXiv:2611.18856)—every `open` problem with all its falsified attempts (or `ruled_out[]` bullets) plus all registered `tools/`. Zero retrieval needed.
- **Large ledger (exceeds `summary_budget_chars`):** **Adaptive compression — never silently drop an open problem:**
  1. **Focused / most recently active problems** (`--focus P#` or `--tag ...`, else most recently updated `open` problems) expand with their full `ruled_out[]` / falsified attempts.
  2. **All other `open` problems** compress to guaranteed **1-line index entries** (`P12 [open | tags | 6 falsified] <name> -> sim show P12`). Even 100 open problems fit in a few KB as 1-liners, so the agent *always* knows a problem has falsified history before touching it—and runs `sim show P12` on demand to pull full attempt details.
  3. **Registered `tools/`** always render as 1-liners so agents never rebuild existing tools.

```markdown
## SIM Briefing (my-port-project)

### Active Problems & Falsified Hypotheses (DO NOT REPEAT without new evidence)
- **P1** [open | phase=parity | ref=refs/case_04.png | 1 falsified]: Output mismatch on reflection pass against reference case_04
  - ✗ ruled out: Projection Y-flip in reflection_pass.cpp (inverted geometry; brightness unchanged) [`captures/p1_a1_diff.png`]

### Other Open Problems (index — run `sim show <P#>` before editing)
- **P7** [open | vulkan, shadows | 5 falsified]: Shadow cascade seams at chunk boundary

### Registered Project Tools (`tools/` -> `.agents/skills/`)
- `tools/capture-frame` — Capture frame & diff against reference (`.agents/skills/capture-frame/SKILL.md`)
```

---

## 7. CLI & `/sim` Interface (`core/sim_cli.py` + `SKILL.md`)

| Command | Purpose |
|---|---|
| `init` | Creates `.sim/config.json`, `.sim/ledger.json`, configures VCS (`tracked` or `.git/info/exclude`), and syncs instructions into configured `sync_targets`. |
| `summary [--focus P#] [--tag ...]` | Renders the agent-first Markdown briefing with adaptive Push-Index + Pull-Detail compression. |
| `open --name "..." [--tags ...] [--meta k=v]` | Opens a new problem `P#` (or returns existing ID on normalized name match). |
| `log P# --hypothesis "..." --change "..." --predicted "..." --observed "..." --verdict falsified\|partial\|fixed\|regressed [--reverted] [--files ...] [--evidence ...] [--harness ...] [--model ...]` | Appends an attempt to `P#` (resolving aliases automatically). |
| `rule-out P# "<concise summary>"` | Appends/consolidates a distilled dead-end bullet into `P#.ruled_out[]` for compact push summaries. |
| `status P# open\|mitigated\|resolved\|archived` | Updates problem status. |
| `merge <src_id> <dst_id>` | Merges duplicate problems, preserving all attempts and recording alias. |
| `show P#` | Prints full attempt history + evidence paths for one problem. |
| `find <query> [--tag ...] [--verdict ...] [--include-archived]` | Searches problems and attempts by keyword, tag, verdict, or file. |
| `check-tools` | Verifies every executable/script in `tools_dir` has a valid matching `SKILL.md` in `skills_dir`; returns non-zero + actionable message if any are missing. |
| `sync` | Re-syncs the managed `<!-- SIM:START --> ... <!-- SIM:END -->` operating rules into all configured targets (`AGENTS.md`, `.agents/rules/sim-harness.md`, etc.) without touching surrounding prose. |

---

## 8. Compaction Resilience & Adapter Contracts

Long-running chats degrade model performance (especially on open models) and compaction can evict the original `SessionStart` briefing. `sim-harness` defends against this with **two redundant layers**:

1. **Always-on system-prompt rule (all harnesses):** The synced block in `AGENTS.md` / `.agents/rules/sim-harness.md` is re-injected on every model call (even immediately after compaction), instructing the agent to run `sim summary` / `sim show P#` after compaction or before testing any hypothesis.
2. **Automatic `PreInvocation` refresh (Antigravity + DSH Cordis):** Because Antigravity does not currently expose a dedicated `PostCompact` hook, `hooks/pre_invocation.py` uses `PreInvocation` (which fires before every model call with `conversationId`, `invocationNum`, `initialNumSteps`, `transcriptPath`, and `cwd`) plus a tiny per-conversation state file in `/tmp` (or `.sim/.hook_state.json`, ignored by Git) to re-inject the compact briefing at 0 LLM tokens whenever:
   - `.sim/ledger.json` changed (`mtime`/hash) since the last injection in this conversation (e.g., updated by a subagent or parallel session),
   - a compaction marker appears in `transcriptPath` (or `initialNumSteps` dropped / reset compared to the last seen value), or
   - `invocationNum - last_injected_invocation >= remind_every_n_invocations` (default `20`).
   This ensures SIM stays fresh in context even across compaction, while keeping fresh-session restarts cheap and lossless.

### 8.1 Antigravity Adapter (`adapters/antigravity/`)
- **Strict no-op outside initialized projects:** `hooks/session_start.py`, `hooks/pre_invocation.py`, and `hooks/stop.py` read camelCase JSON on `stdin`. If `<cwd>/.sim/config.json` does not exist, immediately output `{}` and exit `0` in <20ms.
- **`SessionStart` (`hooks/session_start.py`):** When `push_on_session_start` is `true`, runs `summary`, records the injection state for `conversationId`, and returns `{"injectSteps": [{"systemMessage": {"systemMessage": "<briefing>"}}]}`.
- **`PreInvocation` (`hooks/pre_invocation.py`):** Checks the three refresh conditions above (ledger changed, compaction detected, or `remind_every_n_invocations` reached). If none trigger, returns `{}` in <15ms; if triggered, re-injects the compact briefing as a `systemMessage` and updates the per-conversation state.
- **`Stop` (`hooks/stop.py`):**
  - Checks `continuationActive` (if `true`, outputs `{}` to prevent infinite loops).
  - Runs `tool_gate.check_tools(cwd)`. If undocumented tools exist and `tool_gate_mode == "enforce"`, outputs `{"decision": "continue", "reason": "New tool(s) in tools/ are missing SKILL.md docs: ... Add .agents/skills/<name>/SKILL.md before finishing."}`.
  - Never blocks on `USER_CANCELED`, `ERROR`, or `MAX_INVOCATIONS` (`terminationReason != "NO_TOOL_CALL"`).
- **`skills/sim/SKILL.md`:** Exposes `/sim` slash command, including the interactive `/sim init` tailoring interview and instructions for calling `core/sim_cli.py`.

### 8.2 DSH (DeepSeek Harness / Cordis) Adapter (`adapters/dsh/`)
- **Thin Cordis plugin (`src/index.ts`):** Shells out to `python3 <repo>/core/sim_cli.py summary` on session start and periodic/post-compaction pre-invocation hooks, and `check-tools` on turn completion (strict no-op if `.sim/config.json` is absent). Isolates Cordis event names behind a tiny typed config map so DSH upgrades never touch `core/`.
- **Open `skills/sim/SKILL.md`:** Works directly in DSH (and Claude Code / Codex / Cursor / OpenCode) even without installing the Cordis plugin—teaches the agent how to run `/sim init`, read `sim summary`, log falsified hypotheses, consolidate `ruled_out[]`, and register `tools/` into `.agents/skills/`.

### 8.3 Extending to Any Other Harness
`core/sync.py` is purely declarative over `sync_targets` in `.sim/config.json` (supporting standalone files and `<!-- SIM:START --> ... <!-- SIM:END -->` fenced blocks in `AGENTS.md`, `CLAUDE.md`, etc.), and `ledger.py` accepts any string for `harness` and `model`.

---

## 9. Acceptance Criteria & Test Plan

1. **Zero external Python dependencies:** All `core/*.py` and `adapters/antigravity/hooks/*.py` use Python 3.10+ stdlib only.
2. **Manifest & install checks:**
   - `adapters/antigravity/plugin.json` contains only allowed top-level fields; `hooks.json` matches Antigravity's `SessionStart`, `PreInvocation`, and `Stop` schemas.
   - `install.sh` cleanly symlinks `adapters/antigravity` to `~/.gemini/config/plugins/sim-harness` (supporting `--dry-run` and `--uninstall`).
   - `adapters/dsh/package.json`, `src/index.ts`, and `skills/sim/SKILL.md` are valid and self-contained.
3. **Unit & E2E tests (`pytest tests/`):**
   - `test_ledger.py`: Opening problems, appending attempts with `falsified`/`fixed` verdicts, `ruled_out[]` rollups, deterministic name dedup, `merge` + alias resolution, `archive` exclusion from default `summary`, adaptive **Push-Index + Pull-Detail** compression when exceeding `summary_budget_chars` (verifying **zero** open problems are silently dropped), and `find` filtering.
   - `test_tool_gate.py`: Detecting scripts in `tools/` missing `.agents/skills/<name>/SKILL.md`, validating `SKILL.md` YAML frontmatter (`name` + `description`), ignoring non-tool files (README, `__pycache__`, dotfiles), and rendering registered tools in `summary`.
   - `test_sync.py`: Idempotent fenced-block sync into `AGENTS.md` (preserving surrounding user prose), standalone `.agents/rules/sim-harness.md` sync, and `.git/info/exclude` idempotency in `local` VCS mode.
   - `test_antigravity_hooks.py`: Stdin/stdout camelCase JSON contract tests for `session_start.py`, `pre_invocation.py`, and `stop.py`—verifying `<20ms` no-op outside initialized repos, `SessionStart` briefing injection, `PreInvocation` refresh on `remind_every_n_invocations` / ledger mtime change / simulated compaction step reset (and silent `{}` between triggers), `Stop` enforcement blocking undocumented tools, and safe bypass when `continuationActive: true` or `terminationReason != "NO_TOOL_CALL"`.
   - `test_cli_e2e.py`: Full workflow on `tests/fixtures/toy_project/` simulating a `parity` project: `init` → `open` parity bug → `log` multiple falsified hypotheses + `rule-out` rollup → `summary` displays "DO NOT REPEAT" and compresses overflow open problems to 1-line index entries → add undocumented tool to `tools/` → `check-tools` fails → add `SKILL.md` → `check-tools` passes and tool appears in `summary` → `resolve` + `archive` drops problem from briefing while `find --include-archived` still finds it.
