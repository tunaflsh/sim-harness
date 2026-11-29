# `sim-harness`: Portable SIM Ledger & Tool-Skill Gate

> **Inspired by:** Self-Improvement Memory (SIM) from Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026) — distilled for **human-in-the-loop** multi-session and multi-agent engineering across any harness.

## 1. Purpose & Design Philosophy

Long-running engineering projects fail in two recurring ways across sessions and subagents:
1. **Repeating falsified attempts & regressing past fixes:** Chronological Git history (even when every experiment is committed) quickly grows too large to navigate, and fresh agents rarely pull history before retrying dead ends.
2. **Rebuilding duplicate helper tools:** Agents write ad-hoc inspection, capture, or diff scripts without registering them as discoverable skills, so later agents rebuild the same tools.

`sim-harness` solves both with **zero automated LLM outer loop, zero extra token burn, and minimal surface area**:
- **Evaluated evidence only:** SIM is *not* a TODO or issue tracker. Entries are created only when an attempt has actually been tested (`verdict`: `falsified | partial | fixed | regressed`), specifically to prevent **repetition** and **regression**.
- **System-prompt push via `AGENTS.md`:** Automatically syncs a compact, agent-first SIM briefing + registered `tools/` index into a managed fenced block (`<!-- SIM:START --> ... <!-- SIM:END -->`) in `AGENTS.md` (and any other configured target like `.agents/rules/sim-harness.md` or `CLAUDE.md`). This works natively in **Antigravity, DSH (DeepSeek Harness), Codex CLI, Cursor, OpenCode**, and survives chat compaction automatically with no `SessionStart` or `PreInvocation` hooks.
- **Adaptive Push-Index + Pull-Detail:** Small ledgers push in full; large ledgers never silently drop active problems—they expand recently active/focused entries and compress older ones to 1-line index entries (`sim show P#` pulls full details on demand).
- **Project-adaptable (`/sim init`):** No hardcoded project presets. A brief interactive setup lets you tailor optional metadata fields, tool/skill directories, VCS mode, and `AGENTS.md` sync targets to any concrete project.
- **Tool → `SKILL.md` enforcement:** A deterministic checker (`check-tools`) + optional Antigravity `Stop` hook ensures reusable scripts in `tools/` always get a matching `.agents/skills/<name>/SKILL.md`.

---

## 2. Repository Layout

Lives at `/home/tunaflsh/sim-harness`.

```text
/home/tunaflsh/sim-harness/
├── DESIGN.md                        # This specification
├── README.md                        # Quickstart for Antigravity, DSH, and generic harnesses
├── install.sh                       # Symlinks Antigravity plugin (--dry-run / --uninstall) + prints DSH/generic skill setup
├── core/                            # Zero-dependency Python 3.10+ stdlib engine
│   ├── __init__.py
│   ├── config.py                    # Loads/writes <project>/.sim/config.json
│   ├── ledger.py                    # Evaluated-only SIM ledger CRUD, dedup/merge/aliases, ruled_out rollups, adaptive summary
│   ├── tool_gate.py                 # Deterministic check: tools/ scripts <-> .agents/skills/*/SKILL.md
│   ├── sync.py                      # Declarative sync of managed <!-- SIM:START --> ... <!-- SIM:END --> blocks & standalone rules
│   └── sim_cli.py                   # Unified CLI usable by humans and any harness
├── skills/
│   └── sim/
│       └── SKILL.md                 # Canonical open-standard /sim skill (works directly in DSH, Codex, Claude Code, Cursor, etc.)
├── adapters/
│   └── antigravity/                 # Symlinked to ~/.gemini/config/plugins/sim-harness
│       ├── plugin.json              # Strict allowed top-level fields only
│       ├── hooks.json               # Optional Stop hook enforcing tools/ -> SKILL.md
│       ├── hooks/
│       │   └── stop.py              # Strict <20ms no-op if .sim/ absent; checks tools/ on NO_TOOL_CALL
│       └── skills/
│           └── sim/SKILL.md         # Mirrors skills/sim/SKILL.md (verified in tests so it never drifts)
└── tests/
    ├── test_ledger.py
    ├── test_tool_gate.py
    ├── test_sync.py
    ├── test_antigravity_stop_hook.py
    ├── test_cli_e2e.py
    └── fixtures/
        └── toy_project/             # Minimal git repo for end-to-end tests
```

### `adapters/antigravity/plugin.json` Contract
Use **only** Antigravity's supported top-level manifest keys:
- `name`: `"sim-harness"`
- `displayName`: `"SIM Harness"`
- `description`: `"Portable SIM ledger (evaluated hypotheses & fixes) and tool-to-skill enforcement via AGENTS.md across harnesses."`
- `version`: `"0.1.0"`
- `suggestedPrompts`:
  1. `"/sim init — configure SIM ledger, AGENTS.md sync, and tool rules for this project"`
  2. `"/sim log — record a tested hypothesis or fix into the SIM ledger"`
  3. `"/sim check — verify all project tools have SKILL.md docs"`

---

## 3. Interactive Project Adaptation (`/sim init`)

Running `/sim init` walks through **4 brief tailoring questions** (or accepts flags in `sim_cli.py init`) and writes `.sim/config.json` + `.sim/ledger.json` + synced `AGENTS.md` instructions:

1. **Optional metadata fields:** Any project-specific `meta` keys worth tagging on problems (e.g., `reference`, `repro`, `metric`, `phase`)—default `[]` (just `tags[]` and `evidence[]` file pointers; no hardcoded presets).
2. **Tools & skills convention:**
   - `tools_dir` (default: `"tools"`, or `""` to disable),
   - `skills_dir` (default: `".agents/skills"`),
   - `tool_gate_mode`: `"enforce"` (Antigravity `Stop` hook blocks until new tool has a `SKILL.md`), `"warn"`, or `"off"`.
3. **Summary & auto-sync settings:**
   - `summary_budget_chars`: soft budget (default `3500`) switching from full push to adaptive Push-Index + Pull-Detail compression,
   - `auto_sync_on_write`: `true` (default — automatically re-syncs the managed briefing block whenever `log`, `rule-out`, `status`, `merge`, or `sync` runs).
4. **VCS & sync targets:**
   - `vcs_mode`: `"tracked"` (default — commit `.sim/` in project Git so all agents/sessions/machines share it) or `"local"` (adds `.sim/` to `.git/info/exclude`, never touching `.gitignore`).
   - `sync_targets`: declarative list of files receiving the managed briefing + concise operating rules:
     - Default: `[{"path": "AGENTS.md", "mode": "fenced"}]` (works natively in both **Antigravity** and **DSH**, preserving all hand-written prose outside `<!-- SIM:START --> ... <!-- SIM:END -->`).
     - Optionally add `{"path": ".agents/rules/sim-harness.md", "mode": "standalone"}` or `{"path": "CLAUDE.md", "mode": "fenced"}`.

---

## 4. Target Project Files

```text
<project>/
├── .sim/
│   ├── config.json                  # Project-tailored settings
│   └── ledger.json                  # Evaluated-only SIM ledger
├── AGENTS.md                        # Managed briefing inside <!-- SIM:START --> ... <!-- SIM:END -->
├── tools/                           # Reusable CLI-first project tools (usable by humans + all agents)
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
      "status": "active",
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
1. **No unattempted entries:** A problem `P#` is created only by `sim log` (with at least one evaluated attempt). Problem `status` is `"active"` (has falsified/partial/regressed attempts or active constraints to watch), `"resolved"` (fixed and stable, kept briefly to guard against regressions), or `"archived"` (omitted from default pushed briefing, still searchable via `show` / `find --include-archived`).
2. **Concise by construction:** `hypothesis`, `change`, `predicted`, and `observed` are short 1–2 sentence summaries (soft warning > 280 chars). Raw logs, diffs, and captures are stored only as file-path pointers in `evidence[]`.
3. **Distilled `ruled_out[]` rollups:** When one problem accumulates many falsified attempts, `sim rule-out P# "..."` records compact 1-line dead ends rendered in the briefing while full `attempts[]` stay intact for `sim show P#`.
4. **Deterministic dedup & `aliases`:** Logging against a normalized duplicate problem name reuses the existing `P#`. `sim merge P4 P1` merges attempt histories chronologically and maps `"P4": "P1"` in `aliases`.
5. **Harness & model provenance:** Free-form strings (no hardcoded enum).

---

## 6. Agent-First Briefing Synced into `AGENTS.md`

`sim summary` (and the managed `<!-- SIM:START --> ... <!-- SIM:END -->` block in `AGENTS.md`) is optimized **agent-first**: terse, structured, low-token, and using **Push-Index + Pull-Detail** compression:

- **Fits within `summary_budget_chars`:** Full push of every non-archived problem's `ruled_out[]` / evaluated attempts + all registered `tools/`.
- **Exceeds `summary_budget_chars`:** **Never silently drops an active problem.**
  1. Most recently updated (or `--focus P#` / `--tag`) `active` problems expand with their `ruled_out[]` / attempts.
  2. All remaining `active` / `resolved` (non-archived) problems compress to 1-line index entries (`P7 [active | tags | 5 falsified, 1 partial]: <name> -> sim show P7`), so the agent always knows evaluated history exists before touching that area.
  3. All registered `tools/` always appear as 1-liners.

```markdown
<!-- SIM:START -->
## SIM Memory & Project Tools (managed by sim-harness — do not hand-edit)

Rules:
- Before testing a hypothesis or modifying a tricky area, check the evaluated attempts below (run `sim show <P#>` for details). Do not repeat `falsified` attempts without new contradicting evidence.
- After testing a hypothesis or landing a non-trivial fix, record the evaluated outcome with `sim log ...` (especially falsified/reverted attempts).
- Before building a helper script, check Registered Tools below. Every new reusable script in `tools/` must have `.agents/skills/<name>/SKILL.md`.

### Evaluated Problems (DO NOT REPEAT falsified attempts; guard fixed ones from regression)
- **P1** [active | ref=refs/case_04.png | 1 falsified]: Reflection pass output inverted and dark on case_04
  - ✗ ruled out: Projection Y-flip in reflection_pass.cpp (inverted geometry; brightness unchanged) [`captures/p1_a1_diff.png`]

### Other Tracked Problems (index — run `sim show <P#>` before editing)
- **P7** [active | vulkan, shadows | 5 falsified]: Shadow cascade seams at chunk boundary

### Registered Tools (`tools/` -> `.agents/skills/`)
- `tools/capture-frame` — Capture frame & diff against reference (`.agents/skills/capture-frame/SKILL.md`)
<!-- SIM:END -->
```

---

## 7. CLI & `/sim` Commands (`core/sim_cli.py`)

| Command | Purpose |
|---|---|
| `init` | Creates `.sim/config.json` & `.sim/ledger.json`, configures VCS (`tracked` or `.git/info/exclude`), runs initial `sync`. |
| `log [--id P# \| --name "..."] --hypothesis "..." --change "..." --predicted "..." --observed "..." --verdict falsified\|partial\|fixed\|regressed [--reverted] [--files ...] [--evidence ...] [--tags ...] [--meta k=v] [--harness ...] [--model ...]` | Records an evaluated attempt (creating `P#` if new, resolving `aliases` if existing) and auto-syncs `AGENTS.md` if enabled. |
| `rule-out P# "<concise dead end>"` | Adds a distilled 1-line dead end to `P#.ruled_out[]` and auto-syncs. |
| `status P# active\|resolved\|archived` | Updates problem status (e.g., archive old resolved items out of the briefing) and auto-syncs. |
| `merge <src_id> <dst_id>` | Merges duplicate problem entries chronologically, records alias, and auto-syncs. |
| `summary [--focus P#] [--tag ...]` | Prints the compact agent-first briefing to stdout. |
| `show P#` | Prints full attempt history + evidence paths for one problem. |
| `find <query> [--tag ...] [--verdict ...] [--include-archived]` | Searches problems and attempts (including archived). |
| `check-tools` | Verifies every executable/script in `tools_dir` has a valid matching `SKILL.md` in `skills_dir`. |
| `sync` | Re-syncs the managed `<!-- SIM:START --> ... <!-- SIM:END -->` block into all configured `sync_targets` without modifying surrounding prose. |

---

## 8. Antigravity Optional `Stop` Hook (`adapters/antigravity/hooks/stop.py`)

The only hook in v1—focused strictly on preventing undocumented scripts in `tools/`:
- Reads camelCase JSON on `stdin` (`cwd`, `terminationReason`, `continuationActive`, etc.).
- **Strict no-op (<20ms):** If `<cwd>/.sim/config.json` does not exist, outputs `{}` and exits `0`.
- **Loop & cancel safety:** If `continuationActive` is `true`, or `terminationReason != "NO_TOOL_CALL"`, or `tool_gate_mode != "enforce"`, outputs `{}` and exits `0`.
- **Enforcement:** Runs `tool_gate.check_tools(cwd)`. If scripts in `tools_dir` lack a valid matching `SKILL.md` in `skills_dir`, outputs:
  ```json
  {
    "decision": "continue",
    "reason": "Undocumented tool(s) in tools/: <names>. Add .agents/skills/<name>/SKILL.md (with name + description frontmatter) before finishing."
  }
  ```

---

## 9. Acceptance Criteria & Test Plan

1. **Zero external Python dependencies:** All `core/*.py` and `adapters/antigravity/hooks/stop.py` use Python 3.10+ stdlib only.
2. **Manifest, skill sync & install checks:**
   - `adapters/antigravity/plugin.json` contains only allowed top-level fields; `hooks.json` matches Antigravity's `Stop` schema.
   - `adapters/antigravity/skills/sim/SKILL.md` stays identical to canonical `skills/sim/SKILL.md` (verified by test).
   - `install.sh` cleanly symlinks `adapters/antigravity` to `~/.gemini/config/plugins/sim-harness` (with `--dry-run` and `--uninstall`) and prints setup instructions for DSH / other harnesses.
3. **Unit & E2E tests (`pytest tests/`):**
   - `test_ledger.py`: Evaluated-only creation via `log`, `falsified`/`partial`/`fixed`/`regressed` verdicts, `ruled_out[]` rollups, normalized-name dedup, `merge` + alias resolution, `archive` exclusion from briefing, adaptive Push-Index compression when exceeding `summary_budget_chars` (verifying **zero** active problems are silently dropped), and `find --include-archived`.
   - `test_tool_gate.py`: Detecting scripts in `tools/` missing `.agents/skills/<name>/SKILL.md`, validating `SKILL.md` frontmatter (`name` + `description`), ignoring non-tool files (`README.md`, `__pycache__`, dotfiles), and rendering registered tools in `summary`.
   - `test_sync.py`: Idempotent fenced-block sync into `AGENTS.md` (preserving surrounding user prose, creating file cleanly if absent), standalone rule-file sync, and `.git/info/exclude` idempotency in `local` VCS mode.
   - `test_antigravity_stop_hook.py`: Stdin/stdout camelCase JSON tests verifying `<20ms` no-op outside initialized repos, enforcement blocking undocumented tools, and safe bypass when `continuationActive: true`, `terminationReason != "NO_TOOL_CALL"`, or `tool_gate_mode != "enforce"`.
   - `test_cli_e2e.py`: Full workflow on `tests/fixtures/toy_project/`: `init` → `log` falsified attempts + `rule-out` → verify `AGENTS.md` auto-updates inside `<!-- SIM:START/END -->` without touching user prose → verify overflow compression keeps 1-line index for all active problems → add undocumented tool to `tools/` → `check-tools` fails → add `SKILL.md` → `check-tools` passes and `AGENTS.md` lists the tool → `status resolved` + `archived` removes it from `AGENTS.md` while `find --include-archived` still finds it.
