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
│   │   ├── hooks.json               # SessionStart (push briefing) + Stop (optional tool/ledger gate)
│   │   ├── hooks/
│   │   │   ├── session_start.py     # Strict no-op if .sim/ absent; injects compact briefing + falsified list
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
        └── toy_project/             # Minimal git repo exercising porting/visual-bug + tool-registration workflows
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

1. **Project archetype / problem schema** (preset or custom):
   - `visual-port` (e.g., graphics/mod porting): adds `reference` (e.g. reference image/scene path) and `phase` (e.g. `drivers`, `visual-parity`) metadata fields; encourages evidence paths like frame captures / diff images.
   - `debugging` (systems/concurrency/runtime bugs): adds `repro` (command/test path) and `component`.
   - `optimization` (performance/benchmarks): adds `metric` and `baseline`.
   - `general` (default): minimal `tags[]` and `evidence[]` pointers.
2. **Tools & skills convention:**
   - `tools_dir` (default: `tools`, configurable to e.g. `scripts/dev` or disabled),
   - `skills_dir` (default: `.agents/skills`),
   - `tool_gate_mode`: `"enforce"` (blocks `Stop` until new tool has a `SKILL.md`), `"warn"` (prints a reminder), or `"off"`.
3. **Ledger push & hygiene settings:**
   - `push_on_session_start`: `true | false` (auto-inject compact summary on `SessionStart`),
   - `max_summary_chars`: soft cap (default `3500` chars) so the pushed briefing never bloats context,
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
  "project": "rtx-mc-linux-port",
  "archetype": "visual-port",
  "next_id": 3,
  "aliases": {
    "P5": "P2"
  },
  "problems": [
    {
      "id": "P1",
      "name": "Water reflections inverted and overly dark in scene_04",
      "status": "open",
      "tags": ["vulkan", "water", "visual-parity"],
      "meta": {
        "phase": "visual-parity",
        "reference": "refs/scene_04_water.png"
      },
      "opened_at": "2026-11-28T14:00:00Z",
      "attempts": [
        {
          "attempt": 1,
          "hypothesis": "Vulkan viewport Y-flip missing in reflection pass",
          "change": "Flipped projection Y in src/render/reflection_pass.cpp",
          "predicted": "Water reflections render upright",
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
1. **Strict conciseness:** `hypothesis`, `change`, `predicted`, and `observed` are short 1–2 sentence summaries (CLI warns or enforces configurable soft limits, e.g., 280 chars). Raw logs, diffs, and screenshots live as **path pointers** in `evidence[]`—never pasted inline.
2. **Deterministic deduplication & merging (`aliases`):** Opening a problem with an identical normalized name merges deterministically into the existing ID. Explicit `merge P5 P2` collapses duplicates, preserves attempt history chronologically, and records `"P5": "P2"` in `aliases`.
3. **Explicit `verdict` + `reverted`:** Every attempt records `verdict` (`"falsified" | "partial" | "fixed" | "regressed"`) and whether the change was reverted—making dead ends immediately visible even when they aren't in `git blame`.
4. **Archive to stay lean (`status: "archived"`):** Resolved problems can be archived so they drop out of the default `summary` push briefing while remaining queryable via `show` / `find --include-archived`.
5. **Reusable across harnesses & models:** Each attempt tags `harness` and `model` as free-form strings (no hardcoded enum).

---

## 6. Compact Briefing Format (`sim_cli.py summary`)

Designed to be read in 5 seconds by both humans and fresh agents (and injected automatically on `SessionStart` when `push_on_session_start: true`):

```markdown
## SIM Briefing (rtx-mc-linux-port)

### Open Problems & Falsified Hypotheses (DO NOT REPEAT without new evidence)
- **P1** [open | phase=visual-parity | ref=refs/scene_04_water.png]: Water reflections inverted and overly dark in scene_04
  - ✗ Attempt 1 (`falsified`, reverted): Vulkan viewport Y-flip missing in reflection pass → Geometry inverted; darkness unchanged (`captures/p1_a1_diff.png`)

### Registered Project Tools (`tools/` -> `.agents/skills/`)
- `tools/capture-frame` — Capture Linux Vulkan frame & compute diff against reference image (see `.agents/skills/capture-frame/SKILL.md`)
- `tools/dump-spirv` — Disassemble active shader pipeline SPIR-V (see `.agents/skills/dump-spirv/SKILL.md`)

*(Run `sim show <P#>` for full attempt details or `sim find <query>` to search archived problems.)*
```

Notice how this directly fixes both pain points:
- Every new session / subagent sees **all open problems + already-falsified hypotheses** immediately up front.
- Every new session / subagent sees **the live index of existing project tools** before writing code, preventing duplicate tool creation.
- Truncation safeguard: if open problems exceed `max_summary_chars`, prioritize most-recently-updated `open` problems and list remaining IDs + titles in one compact footer line.

---

## 7. CLI & `/sim` Interface (`core/sim_cli.py` + `SKILL.md`)

| Command | Purpose |
|---|---|
| `init` | Creates `.sim/config.json`, `.sim/ledger.json`, configures VCS (`tracked` or `.git/info/exclude`), and syncs instructions into configured `sync_targets`. |
| `summary` | Renders the compact Markdown briefing (open problems, falsified attempts, registered `tools/`). |
| `open --name "..." [--tags ...] [--meta k=v]` | Opens a new problem `P#` (or returns existing ID on normalized name match). |
| `log P# --hypothesis "..." --change "..." --predicted "..." --observed "..." --verdict falsified\|partial\|fixed\|regressed [--reverted] [--files ...] [--evidence ...] [--harness ...] [--model ...]` | Appends an attempt to `P#` (resolving aliases automatically). |
| `status P# open\|mitigated\|resolved\|archived` | Updates problem status. |
| `merge <src_id> <dst_id>` | Merges duplicate problems, preserving all attempts and recording alias. |
| `show P#` | Prints full details + evidence paths for one problem. |
| `find <query> [--tag ...] [--verdict ...] [--include-archived]` | Searches problems and attempts by keyword, tag, verdict, or file. |
| `check-tools` | Verifies every executable/script in `tools_dir` has a valid matching `SKILL.md` in `skills_dir`; returns non-zero + actionable message if any are missing. |
| `sync` | Re-syncs the managed `<!-- SIM:START --> ... <!-- SIM:END -->` operating rules into all configured targets (`AGENTS.md`, `.agents/rules/sim-harness.md`, etc.) without touching surrounding prose. |

---

## 8. Adapter Contracts

### 8.1 Antigravity Adapter (`adapters/antigravity/`)
- **Strict no-op outside initialized projects:** Both `hooks/session_start.py` and `hooks/stop.py` read camelCase JSON on `stdin` (`cwd`, `conversationId`, `modelName`, `continuationActive`, etc.). If `<cwd>/.sim/config.json` does not exist, immediately output `{}` and exit `0` in <20ms.
- **`SessionStart` (`hooks/session_start.py`):** When `push_on_session_start` is `true`, runs `summary` and returns `{"injectSteps": [{"systemMessage": {"systemMessage": "<briefing>"}}]}` (so the agent sees open problems, falsified hypotheses, and existing tools before its first thought).
- **`Stop` (`hooks/stop.py`):**
  - Checks `continuationActive` (if `true`, outputs `{}` to prevent infinite loops).
  - Runs `tool_gate.check_tools(cwd)`. If undocumented tools exist and `tool_gate_mode == "enforce"`, outputs `{"decision": "continue", "reason": "New tool(s) in tools/ are missing SKILL.md docs: ... Add .agents/skills/<name>/SKILL.md before finishing."}`.
  - Never blocks on `USER_CANCELED`, `ERROR`, or `MAX_INVOCATIONS` (`terminationReason != "NO_TOOL_CALL"`).
- **`skills/sim/SKILL.md`:** Exposes `/sim` slash command, including the interactive `/sim init` tailoring interview and instructions for calling `core/sim_cli.py`.

### 8.2 DSH (DeepSeek Harness / Cordis) Adapter (`adapters/dsh/`)
- **Thin Cordis plugin (`src/index.ts`):** Shells out to `python3 <repo>/core/sim_cli.py summary` on session start and `check-tools` on turn completion (strict no-op if `.sim/config.json` is absent). Isolates Cordis event names behind a tiny typed config map so DSH upgrades never touch `core/`.
- **Open `skills/sim/SKILL.md`:** Works directly in DSH (and Claude Code / Codex / Cursor / OpenCode) even without installing the Cordis plugin—teaches the agent how to run `/sim init`, read `sim summary`, log falsified hypotheses, and register `tools/` into `.agents/skills/`.

### 8.3 Extending to Any Other Harness
`core/sync.py` is purely declarative over `sync_targets` in `.sim/config.json` (supporting standalone files and `<!-- SIM:START --> ... <!-- SIM:END -->` fenced blocks in `AGENTS.md`, `CLAUDE.md`, etc.), and `ledger.py` accepts any string for `harness` and `model`.

---

## 9. Acceptance Criteria & Test Plan

1. **Zero external Python dependencies:** All `core/*.py` and `adapters/antigravity/hooks/*.py` use Python 3.10+ stdlib only.
2. **Manifest & install checks:**
   - `adapters/antigravity/plugin.json` contains only allowed top-level fields; `hooks.json` matches Antigravity's `SessionStart` and `Stop` schemas.
   - `install.sh` cleanly symlinks `adapters/antigravity` to `~/.gemini/config/plugins/sim-harness` (supporting `--dry-run` and `--uninstall`).
   - `adapters/dsh/package.json`, `src/index.ts`, and `skills/sim/SKILL.md` are valid and self-contained.
3. **Unit & E2E tests (`pytest tests/`):**
   - `test_ledger.py`: Opening problems, appending attempts with `falsified`/`fixed` verdicts, deterministic name dedup, `merge` + alias resolution, `archive` exclusion from default `summary`, `max_summary_chars` truncation, and `find` filtering.
   - `test_tool_gate.py`: Detecting scripts in `tools/` missing `.agents/skills/<name>/SKILL.md`, validating `SKILL.md` YAML frontmatter (`name` + `description`), ignoring non-tool files (README, `__pycache__`, dotfiles), and rendering registered tools in `summary`.
   - `test_sync.py`: Idempotent fenced-block sync into `AGENTS.md` (preserving surrounding user prose), standalone `.agents/rules/sim-harness.md` sync, and `.git/info/exclude` idempotency in `local` VCS mode.
   - `test_antigravity_hooks.py`: Stdin/stdout camelCase JSON contract tests for `session_start.py` and `stop.py`—verifying `<20ms` no-op outside initialized repos, `SessionStart` briefing injection, `Stop` enforcement blocking undocumented tools, and safe bypass when `continuationActive: true` or `terminationReason != "NO_TOOL_CALL"`.
   - `test_cli_e2e.py`: Full workflow on `tests/fixtures/toy_project/` simulating a `visual-port` project: `init` → `open` visual bug → `log` falsified hypothesis → `summary` displays "DO NOT REPEAT" → add undocumented tool to `tools/` → `check-tools` fails → add `SKILL.md` → `check-tools` passes and tool appears in `summary` → `resolve` + `archive` drops problem from briefing while `find --include-archived` still finds it.
