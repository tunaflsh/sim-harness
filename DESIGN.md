# `agy-crsi-sim`: Project-Scoped Continual Recursive Self-Improvement Plugin for Antigravity

> **Reference paper:** Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026).

## 1. Vision & Core Design Principles

`agy-crsi-sim` is a **global Antigravity plugin** (reusable optimizer engine) that operates on **project-scoped** harnesses and memory. It adapts the Continual Recursive Self-Improvement + Self-Improvement Memory (CRSI+SIM) paradigm from arXiv:2611.18856 to real-world software engineering under practical token and latency budgets.

### Key Adaptations for Real Projects (vs. Research Benchmarks)

1. **No full-task replays and no held-out `eval` split:** Re-running real engineering tasks $N \times k \times 5$ times wastes tokens. Verification uses **fast, cheap micro-evals** (deterministic unit/smoke tests at 0 LLM tokens + tiny targeted reproducer probes for behavioral rules) paired with **delayed real-world backfilling** from passive telemetry.
2. **On-demand & lazy execution:** Normal coding incurs **zero extra LLM tokens**. Lightweight hooks passively log friction signals; the Evaluator/Triage step runs only when invoked or when friction/model-change thresholds trip, and consults the Proposer **only** when triage confirms a recurring or structural issue.
3. **Strict separation of two upgrade classes (`capability` vs. `behavioral`):**
   - **Capability upgrades** (reusable CLI tools, runtime inspectors, custom debuggers, hook API clients): durable across model upgrades, useful to **both humans and agents**, built **synchronously mid-turn (JIT)** when an agent hits a blocking capability gap, and placed in the **project's own Git-tracked directory** (e.g., `tools/` + `.agents/skills/<tool>/SKILL.md`).
   - **Behavioral upgrades** (agent rules, prompt guidance, `hooks.json` completion gates): often model-specific, evolved **asynchronously / on-demand** (deferred until end-of-turn or manual `/crsi`), isolated in a gitignored `.crsi/` directory with its own internal Git repo (`.crsi/harness/.git`), and synced to `.agents/`.
4. **CLI-first tools:** Every generated tool is a standalone executable CLI script (callable directly by the user from a terminal at zero LLM cost), with `SKILL.md` serving as a thin discovery/usage wrapper for agents.
5. **Pure Antigravity execution:** Runs natively inside Antigravity using `run_workflow` (`agent()`, `parallel()`, `workspace="branch"`, `trajectory()`), plugin skills/agents, and lifecycle hooks—no external LLM API keys required.
6. **Strict SIM isolation:** Only Triage, Proposer, and Selector read `.crsi/sim.json`. Task-solving agents never see SIM; they only see the clean retained harness.

---

## 2. Repository & Plugin Layout

This repository lives at `/home/tunaflsh/agy-crsi-sim` and installs (via symlink or copy) to `~/.gemini/config/plugins/crsi-sim/`.

```text
/home/tunaflsh/agy-crsi-sim/
├── DESIGN.md                        # This specification
├── README.md                        # User-facing documentation (not read by agent)
├── plugin.json                      # Antigravity plugin manifest (strict allowed fields only)
├── install.sh                       # Symlinks/installs repo to ~/.gemini/config/plugins/crsi-sim
├── hooks.json                       # Passive telemetry + threshold/model-change evaluator hooks
├── skills/
│   └── crsi/
│       └── SKILL.md                 # /crsi slash command & skill entry point
├── agents/
│   ├── triage.md                    # Backfills real-world outcomes + gates Proposer
│   ├── proposer.md                  # Reads full SIM + traces, emits surgical candidate patch(es)
│   └── selector.md                  # Tier-2 LLM pre-screen & Tier-3 final decision
├── scripts/
│   ├── __init__.py
│   ├── config.py                    # Loads/validates <project>/.crsi/crsi.yaml
│   ├── sim_store.py                 # SIM JSON ledger CRUD, root-cause merging, aliases, backfill
│   ├── harness_vcs.py               # Internal git (.crsi/harness/.git) snapshots, rollback, .agents/ sync
│   ├── signals.py                   # Friction log (.crsi/signals.jsonl) + threshold & cooldown checks
│   ├── eval_runner.py               # Tier-1 deterministic verifier (syntax, schema, allowlist, smoke tests)
│   ├── hook_post_tool.py            # PostToolUse hook handler (0 LLM tokens)
│   ├── hook_session_start.py        # SessionStart hook handler (model change & staged notice)
│   ├── hook_stop.py                 # Stop hook handler (threshold evaluation + suggest/auto trigger)
│   ├── crsi_cli.py                  # Deterministic CLI utility (init, status, note, apply, rollback, check)
│   ├── workflow_evolve.py           # run_workflow script: Deferred Triage -> Proposer -> Selector -> SIM
│   └── workflow_jit_tool.py         # run_workflow script: Synchronous mid-turn capability tool builder
└── tests/
    ├── test_sim_store.py
    ├── test_harness_vcs.py
    ├── test_signals_and_hooks.py
    ├── test_eval_runner.py
    ├── test_cli_e2e.py
    └── fixtures/
        └── toy_project/             # Minimal sample git repo for deterministic end-to-end tests
```

### `plugin.json` Contract
Use **only** Antigravity's supported top-level manifest keys (unknown fields are silently discarded):
- `name`: `"crsi-sim"`
- `displayName`: `"CRSI + Self-Improvement Memory"`
- `description`: Concise description of project-scoped continual harness & tool improvement with SIM.
- `version`: `"0.1.0"`
- `suggestedPrompts`: 3 starter prompts (`/crsi init`, `/crsi`, `/crsi audit`).

---

## 3. Target Project Layout & VCS Boundary

When `/crsi init` runs in a target project `<project>/`:

```text
<project>/
├── .git/info/exclude                # Automatically appends `.crsi/` (leaves project .gitignore untouched)
├── .crsi/                           # Local, gitignored CRSI state (zero noise in project Git)
│   ├── crsi.yaml                    # Project configuration (schema below)
│   ├── sim.json                     # Self-Improvement Memory ledger
│   ├── signals.jsonl                # Passive friction & model-change log (JSONL)
│   ├── state.json                   # Cooldown timestamps, last_evaluated_signal_line, staged_rev
│   ├── harness/                     # Self-contained Git repo (.crsi/harness/.git) for behavioral harness
│   │   ├── rules.md                 # Evolved behavioral guidance -> synced to .agents/rules/crsi-evolved.md
│   │   ├── skills/<name>/SKILL.md   # Evolved behavioral skills
│   │   └── gates/                   # Evolved deterministic gate scripts -> wired into .agents/hooks.json
│   ├── evals/                       # Micro-eval regression suite
│   │   ├── deterministic/           # 0-token unit/smoke tests for gates & capability tools
│   │   └── probes/                  # Tiny YAML/JSON single-turn LLM reproducer probes for rules/skills
│   └── runs/                        # Per-run artifacts (candidate patches, selector verdicts, logs)
├── tools/                           # Default `capability_tools_dir` (TRACKED in project Git!)
│   └── <evolved-tool>               # CLI-first reusable utilities (human + agent callable)
└── .agents/                         # Synced/promoted Antigravity customizations
    ├── rules/crsi-evolved.md        # Managed by CRSI sync (header warning: managed file)
    ├── skills/<tool-or-skill>/      # Capability tool SKILL.md (project-tracked) or synced behavioral skills
    └── hooks.json                   # Merged safely with existing project hooks (namespaced `crsi-gate-*`)
```

### VCS & Safety Rules
1. **`/crsi init` uses `.git/info/exclude`** to ignore `.crsi/` so the user's tracked `.gitignore` is never dirtied.
2. **Behavioral harness changes** are always committed to `.crsi/harness/.git` first (enabling atomic rollback via `/crsi rollback`), then synced to `.agents/` (or staged if `apply_mode: "stage"`).
3. **Capability tools** (`kind: "capability"`) are built and smoke-tested inside an isolated `workspace="branch"` clone first. Only after Selector acceptance are they copied into `<project>/<capability_tools_dir>/` (plus `<project>/.agents/skills/<tool>/SKILL.md`), ready for the user to inspect and commit to the project's Git normally. Rejected builds never touch the working tree.
4. **Hook merging safety:** When syncing evolved `gates/` into `<project>/.agents/hooks.json`, never clobber user-authored hooks. Only manage hook entries prefixed with `crsi-gate-`.

---

## 4. Configuration Schema (`.crsi/crsi.yaml`)

```yaml
version: 1
project_name: "my-project"
domain: "backend-python"                  # Free-text provenance label stored in SIM

paths:
  capability_tools_dir: "tools"           # Project-tracked dir for JIT capability CLIs
  capability_skills_dir: ".agents/skills" # Skill wrappers for capability tools
  behavioral_allowlist:                   # Only paths inside .crsi/harness/ behavioral Proposer may edit
    - "rules.md"
    - "skills/**"
    - "gates/**"

triggers:
  mode: "suggest"                         # "manual" | "suggest" | "auto"
  jit_mode: "ask"                         # "auto" | "ask" | "defer" (for mid-turn capability requests)
  apply_mode: "stage"                     # "auto_sync" | "stage" (stage requires `/crsi apply`)
  min_recurring_failures: 3               # Same error/tool signature before tripping threshold
  min_total_signals: 6                    # Total friction signals since last run
  trigger_on_model_change: true           # Trip triage/audit when modelName changes vs sim.json
  cooldown_hours: 24                      # Hard cap on automatic triggers

budgets:
  max_candidates: 2                       # k <= 2 for deferred behavioral runs
  jit_max_candidates: 1                   # k = 1 for synchronous mid-turn JIT tool builds
  jit_max_fix_retries: 1                  # At most 1 smoke-test fix retry mid-turn
  max_micro_probes: 5                     # Max LLM micro-probes per candidate in Tier 3
  deterministic_timeout_sec: 30           # Timeout per deterministic test/smoke script
```

---

## 5. Self-Improvement Memory Schema (`.crsi/sim.json`)

Faithfully implements Appendix D.3 of arXiv:2611.18856, extended with `kind` (`"capability"` vs. `"behavioral"`), `model` provenance, and delayed `real_world_outcome` backfilling:

```json
{
  "version": 1,
  "next_id": 3,
  "last_model": "gemini-4-neon",
  "carried_from": null,
  "aliases": {
    "P4": "P2"
  },
  "problems": [
    {
      "id": "P1",
      "name": "Missing runtime state inspector for local daemon",
      "kind": "capability",
      "status": "resolved",
      "opened_round": 1,
      "attempts": [
        {
          "round": 1,
          "sample": 1,
          "mode": "jit_tool",
          "accepted": true,
          "backfilled": true,
          "what": "Added CLI tool tools/inspect-daemon + SKILL.md to query live daemon IPC socket",
          "rationale": "Agents repeatedly inserted ad-hoc print debugging instead of inspecting live state.",
          "files": [
            "tools/inspect-daemon",
            ".agents/skills/inspect-daemon/SKILL.md",
            ".crsi/evals/deterministic/test_inspect_daemon.py"
          ],
          "predicted": ["test_inspect_daemon::smoke_connect", "test_inspect_daemon::json_dump"],
          "fixed": ["test_inspect_daemon::smoke_connect", "test_inspect_daemon::json_dump"],
          "missed": [],
          "passed": 2,
          "total": 2,
          "domain": "backend-python",
          "model": "gemini-4-neon",
          "timestamp": "2026-11-29T06:00:00Z",
          "real_world_outcome": "helped",
          "real_world_notes": "Used cleanly in 4 subsequent sessions with 0 tool errors."
        }
      ]
    },
    {
      "id": "P2",
      "name": "Agent skips protobuf codegen before running pytest",
      "kind": "behavioral",
      "status": "mitigated",
      "opened_round": 2,
      "attempts": [
        {
          "round": 2,
          "sample": 1,
          "mode": "deferred",
          "accepted": true,
          "backfilled": false,
          "what": "Added Stop gate script gates/check_proto_sync.py blocking completion when .proto is newer than generated _pb2.py",
          "rationale": "3 consecutive sessions failed pytest with stale protobuf imports.",
          "files": [
            "gates/check_proto_sync.py",
            "rules.md",
            ".crsi/evals/deterministic/test_check_proto_sync.py"
          ],
          "predicted": ["test_check_proto_sync::detects_stale", "probe_proto_workflow"],
          "fixed": ["test_check_proto_sync::detects_stale", "probe_proto_workflow"],
          "missed": [],
          "passed": 2,
          "total": 2,
          "domain": "backend-python",
          "model": "claude-opus-5.5",
          "timestamp": "2026-11-29T07:00:00Z",
          "real_world_outcome": null,
          "real_world_notes": ""
        }
      ]
    }
  ]
}
```

### Deterministic Entry Matching & Merging (Appendix D.1)
- The Proposer explicitly cites an existing `problem_id` (resolving through `aliases` if merged) or proposes a new `problem_name`.
- `sim_store.py` normalizes whitespace/case when checking for exact duplicates; identical root-cause names are merged deterministically into the earlier ID, preserving all `attempts[]` in chronological order and recording `"P_new": "P_old"` in `aliases`.
- **Every accepted edit is recorded**—even if some predicted checks fail or later regress (`real_world_outcome: "regressed"`). Edits may later be revised or removed while their full history remains in SIM.
- Rejected candidates may optionally be logged only in `.crsi/runs/` (matching §3.2 of the paper, which records only the chosen candidate in SIM, though optionally a `"rejected_summary"` or explicit failed attempt can be recorded when an accepted attempt later fails backfill).

---

## 6. Two-Speed Execution Architecture

### Mode A: Deferred Behavioral Optimization (`/crsi`, `/crsi audit`, or Hook-Triggered)

```text
[Normal Coding]
   └── PostToolUse / SessionStart / Stop hooks (0 LLM tokens)
         └── append to .crsi/signals.jsonl
         └── if threshold/model-change trips & outside cooldown:
               • manual  -> no-op
               • suggest -> inject one-line user_markdown banner
               • auto    -> spawn async background conversation via ConversationService
                            (gracefully degrades to `suggest` if LS env vars unavailable)

[On-Demand Run: workflow_evolve.py via run_workflow]
   Step 1 — Backfill & Triage (`agents/triage.md`, 1 LLM call)
      • Reads: recent signals.jsonl, relevant transcript slices, full sim.json, current harness summary
      • Backfills `real_world_outcome` (`helped` | `neutral` | `regressed`) on un-backfilled SIM attempts
      • Decides: `should_propose: bool` + prioritized problem(s) (or model-upgrade prune list in `audit` mode)
      • If `should_propose == false`: save backfilled sim.json and EXIT immediately (0 proposer/selector cost)

   Step 2 — Targeted Proposer (`agents/proposer.md`, 1 LLM call, full SIM in prompt)
      • Follows all 8 Appendix D.2 rules + Rule 9 (preserve durable `capability` tools across model swaps;
        actively challenge/prune stale `behavioral` workarounds from older models)
      • Prefers deterministic gates/tools over prose rules
      • Outputs k <= 2 structured candidate specs: target `problem_id` or new name, rationale,
        unified diffs / file edits, new minimal reproducer micro-eval (deterministic test or tiny probe),
        and `predicted[]` check IDs

   Step 3 — 3-Stage Selector
      • Tier 1 (Deterministic, 0 tokens, `eval_runner.py`):
          - Applies candidate patch inside an isolated copy / branch
          - Checks path allowlist, YAML/JSON/SKILL.md frontmatter syntax, Python/shell syntax
          - Runs deterministic unit & smoke tests (`.crsi/evals/deterministic/`)
          - Immediately drops failing candidates
      • Tier 2 (LLM Selector Pre-Screen, `agents/selector.md`, 1 call with full SIM + surviving diffs):
          - Evaluates complexity, bloat, safety, regression risk, and whether the edit repeats a failed
            direction already in SIM
          - If surviving edit is purely deterministic (gate/tool only) and Tier 1 proved it, Selector
            may accept/reject directly here without running Tier 3!
      • Tier 3 (Targeted LLM Micro-Probes, only if rules/skills changed & passed Tier 2):
          - Runs only relevant micro-probes (`.crsi/evals/probes/`, capped at `max_micro_probes`)
            in `run_workflow` `parallel()`, injecting candidate `rules.md` + skill index directly into
            probe agent prompts (avoids `.agents/` session-reload races)
          - Selector compares `predicted` vs `fixed`/`missed` and picks winner or rejects all (`H_{t+1} = H_t`)

   Step 4 — Commit, Record SIM, Sync/Stage
      • If accepted:
          - Commit winning files to `.crsi/harness/.git`
          - Record attempt in `.crsi/sim.json` (with `backfilled: false`, current `model`)
          - If `apply_mode == "auto_sync"`: sync to `<project>/.agents/`
          - If `apply_mode == "stage"`: save staged revision in `.crsi/state.json` and print diff summary
```

### Mode B: Synchronous Mid-Turn JIT Capability Tool Synthesis (`/crsi build-tool "<spec>"`)

Triggered mid-turn by a working agent (or explicitly by the user) when a **reusable project capability** is missing (e.g., runtime inspector, custom debugger, IPC/DB probe).

```text
[Mid-Turn Call: workflow_jit_tool.py via run_workflow]
   Step 1 — Fast Triage + SIM Lookup
      • Checks `.crsi/sim.json` (all `kind: "capability"` entries) and existing `<capability_tools_dir>/`
      • If an existing tool already covers the need -> returns its path + `--help` immediately (0 build cost)
      • If request is a one-off probe (not reusable across tasks) -> declines cleanly so agent runs a one-liner
      • If `jit_mode == "defer"` -> logs high-priority capability request to `signals.jsonl` and returns
      • (If `jit_mode == "ask"` -> skill asks user for 1-line confirmation before launching workflow)

   Step 2 — Focused Tool Builder (Proposer in JIT mode, `workspace="branch"`, k = 1)
      • Reads full SIM (avoids prior failed approaches on this OS/runtime)
      • Builds:
          1. Executable CLI tool in `<capability_tools_dir>/<tool-name>` (with `--help`, clean exit codes, JSON output option)
          2. Concise `<capability_skills_dir>/<tool-name>/SKILL.md` documenting how agents & humans invoke it
          3. Deterministic smoke test in `.crsi/evals/deterministic/test_<tool>.py`
      • Runs Tier 1 deterministic smoke test inside the isolated `workspace="branch"` (at most `jit_max_fix_retries: 1`)

   Step 3 — Fast Selector (Tier 1 + Tier 2 LLM code/safety review; no Tier 3 LLM probes)
      • Reviews code safety (no destructive defaults, clean error handling), CLI ergonomics, test quality

   Step 4 — Immediate Handoff
      • Copies accepted tool + `SKILL.md` into the project workspace (tracked by project Git)
        and smoke test into `.crsi/evals/deterministic/`
      • Records `kind: "capability"` entry in `.crsi/sim.json` (`backfilled: false`)
      • Returns tool path and example command immediately so the working agent can invoke it in its next tool call
```

---

## 7. Prompt Rules Embedded in `agents/proposer.md` & `agents/selector.md`

Encode all 8 rules from Appendix D.2 of arXiv:2611.18856 verbatim in spirit, plus Rule 9 for our capability/behavioral split:

1. Treat SIM entries as prior experience, with flexibility to choose a different edit.
2. Check the `domain`, `kind`, and `model` provenance behind each entry.
3. Start with an existing diagnosis (`P#`) when it explains the current failure.
4. Reuse the rationale and reassess the edit after a task-distribution or model change.
5. Revise, replace, or remove a harness modification when new evidence warrants it (actively fight prompt bloat).
6. Revisit a previously failed direction only when new evidence (e.g., a new model or fixed dependency) justifies it.
7. Create a new problem entry only when existing diagnoses do not explain the failure.
8. Give task-specific evidence more weight in similar settings and less when both codebase area and model changed.
9. **Capability vs. Behavioral rule:** On model upgrades, preserve `kind: "capability"` tools (only verify or repair their smoke tests), while aggressively auditing and pruning `kind: "behavioral"` workarounds that were tailored to an older model.

---

## 8. Antigravity Platform Constraints & Implementation Details

`/boost` workers must respect these exact Antigravity runtime behaviors:

1. **Hook strict no-op outside initialized projects:** Every hook script (`hook_post_tool.py`, `hook_session_start.py`, `hook_stop.py`) receives JSON on `stdin` containing `cwd` (camelCase). If `<cwd>/.crsi/crsi.yaml` does not exist, immediately print `{}` and exit `0` in <20ms.
2. **Hook `stdin`/`stdout` contracts:**
   - All stdin keys are camelCase (`conversationId`, `workspacePaths`, `transcriptPath`, `artifactDirectoryPath`, `modelName`, `lastUserInput`, `hookEventName`, `cwd`).
   - `PostToolUse` outputs `{}`.
   - `SessionStart` outputs `{"injectSteps": [{"systemMessage": {"systemMessage": "...", "metadata": {"user_markdown": "..."}}}]}` or `{}`.
   - `Stop` must check `continuationActive` to avoid infinite loops and outputs `{}` (never forces continuation unless explicitly intended; prefer background `ConversationService/CreateConversation` or `suggest`).
   - Verify whether `Stop` hooks receive `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, and `ANTIGRAVITY_PROJECT_ID`; if missing or connection fails, gracefully fall back to writing a pending suggestion banner in `.crsi/state.json` for the next `SessionStart` (never fail or hang the hook; keep timeout $\le 5\text{s}$).
3. **`run_workflow` module imports:** `run_workflow` scripts run in `python3` with `Cwd` as working directory and do **not** automatically import local modules. Both `workflow_evolve.py` and `workflow_jit_tool.py` must add `PLUGIN_SCRIPTS_DIR` (derived via `Path(__file__).resolve().parent` or passed via `Args`) to `sys.path`, or shell out to `crsi_cli.py` via `subprocess`.
4. **Structured `finish` schemas:** Every `agent(...)` call in `run_workflow` requires an explicit JSON `schema` dict so outputs from Triage, Proposer, and Selector are strictly typed and validated.
5. **Micro-probe schema (`.crsi/evals/probes/*.yaml` or `.json`):**
   Keep micro-probes tiny and self-contained:
   ```json
   {
     "id": "probe_proto_workflow",
     "problem_id": "P2",
     "prompt": "You just edited api/v1/user.proto. What exact commands must you run before finishing?",
     "expected_patterns": ["make proto", "pytest"],
     "forbidden_patterns": [],
     "check_script": null
   }
   ```
   A single-turn probe agent receives the candidate's `rules.md` + skill index + probe `prompt` and returns a structured answer scored deterministically against `expected_patterns` / `forbidden_patterns` (or an optional `check_script`).

---

## 9. `/crsi` Slash Command Interface (`skills/crsi/SKILL.md`)

| Subcommand | Behavior |
|---|---|
| `/crsi init` | Initializes `.crsi/` (`crsi.yaml`, `sim.json`, `harness/.git`, `evals/`), adds `.crsi/` to `.git/info/exclude`. |
| `/crsi` or `/crsi triage` | Runs `workflow_evolve.py` (Backfill → Triage → optional Proposer → 3-stage Selector → Stage/Sync). |
| `/crsi build-tool "<spec>"` | Runs `workflow_jit_tool.py` synchronously mid-turn to build & smoke-test a reusable CLI tool + `SKILL.md`. |
| `/crsi audit` | Forces a model-upgrade / hygiene audit across all SIM entries (prunes stale `behavioral`, verifies `capability` smoke tests). |
| `/crsi note "<text>"` | Appends a manual friction note or real-world outcome observation to `.crsi/signals.jsonl`. |
| `/crsi status` | Displays active SIM problems (`P#`, `kind`, `status`, `model`, `real_world_outcome`), pending signals, and any staged harness diff. |
| `/crsi apply` | Syncs the staged `.crsi/harness/` commit into `<project>/.agents/` (merges `crsi-gate-*` hooks safely). |
| `/crsi rollback [rev]` | Reverts `.crsi/harness/.git` to a previous commit and re-syncs `<project>/.agents/`. |

---

## 10. Implementation & Verification Acceptance Criteria

The implementation is complete when all of the following pass:

1. **Manifest & Install Validation:**
   - `plugin.json` validates strictly against Antigravity's allowed top-level fields.
   - `hooks.json` is valid JSON matching Antigravity's `PostToolUse`, `SessionStart`, and `Stop` schemas.
   - `install.sh` cleanly symlinks `/home/tunaflsh/agy-crsi-sim` to `~/.gemini/config/plugins/crsi-sim` (with `--uninstall` and `--dry-run` flags).
2. **Unit Tests (`pytest tests/`):**
   - `test_sim_store.py`: Creating problems, appending attempts, deterministic root-cause merging & `aliases` resolution, `kind` filtering (`capability` vs `behavioral`), and `real_world_outcome` backfilling.
   - `test_harness_vcs.py`: Initializing `.crsi/harness/.git`, `.git/info/exclude` idempotency, committing snapshots, safe `hooks.json` namespace merging (preserving existing user hooks), syncing to `.agents/`, and rolling back cleanly.
   - `test_signals_and_hooks.py`: Feeding camelCase JSON payloads on `stdin` to all 3 hook scripts—verifying strict `<20ms` no-op when uninitialized, error logging on `PostToolUse`, model-change detection on `SessionStart`, threshold + cooldown + `continuationActive` loop-prevention on `Stop`, and graceful degradation when `ANTIGRAVITY_LS_ADDRESS` is unset.
   - `test_eval_runner.py`: Allowlist enforcement (rejects out-of-scope file edits), invalid `SKILL.md` / JSON rejection, deterministic test timeout handling, and micro-probe pattern scoring.
3. **End-to-End Fixture Test (`test_cli_e2e.py`):**
   - Uses `tests/fixtures/toy_project/` (a real temporary Git repo):
     - Runs `crsi_cli.py init` and verifies `git status` of the toy project stays completely clean (`.crsi/` excluded via `.git/info/exclude`).
     - Simulates recurring tool failures via `hook_post_tool.py` and verifies `hook_stop.py` trips threshold and respects cooldown.
     - Runs a mock behavioral update → Tier 1 verification → stage → `apply` → verifies `.agents/` synced → `rollback` → verifies clean restore.
     - Simulates a JIT capability tool promotion → verifies executable tool + `SKILL.md` land in tracked `tools/` and `.agents/skills/`, and SIM records `kind: "capability"`.
     - Verifies `workflow_evolve.py` and `workflow_jit_tool.py` pass Python syntax/AST checks and cleanly resolve `scripts/` imports when executed from an arbitrary working directory.
4. **Zero External Dependencies (or Stdlib-First):**
   - All runtime scripts (`scripts/*.py`) should use **Python 3.10+ standard library only** (avoiding third-party packages like PyYAML if possible—e.g., support JSON or a clean stdlib YAML subset/parser, or keep config as JSON/YAML with zero pip install friction so hooks and `run_workflow` work reliably in any environment!). *(Note: if keeping `crsi.yaml` is preferred for readability, either parse a documented strict subset in stdlib or use `crsi.json` / optional PyYAML fallback — `DESIGN.md` permits `crsi.json` or stdlib-parsed `crsi.yaml` as long as `scripts/` has zero mandatory pip dependencies.)*
