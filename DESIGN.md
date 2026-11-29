# `sim-harness`: Portable, Project-Scoped Self-Improvement Memory for Agent Harnesses

> **Reference paper:** Yu et al., *Self-Improvement Memory Enables Continual Recursive Self-Improvement* ([arXiv:2611.18856](https://arxiv.org/pdf/2611.18856), Nov 2026).

## 1. Vision & Core Design Principles

`sim-harness` is a **portable, harness-agnostic CRSI+SIM core engine** with thin **harness adapters**—shipping first-class support for **Antigravity** and **DSH (DeepSeek Harness, `@deepseek-ai/dsh` / Cordis)**, and designed to extend cleanly to any popular agent harness (Claude Code, Codex CLI, Gemini CLI, Cursor, OpenCode, etc.) while sharing a single project-local `.crsi/` state across harnesses and models.

### Key Adaptations for Real Projects (vs. Research Benchmarks)

1. **Harness-portable core + thin adapters:** All SIM logic, VCS snapshotting, friction logging, deterministic verification, and canonical prompt templates live in a zero-dependency Python `core/`. Thin adapters under `adapters/antigravity/` and `adapters/dsh/` wire lifecycle hooks, sync targets, and agent runners into that shared core—so switching between Antigravity and DSH on the same project carries one unified `.crsi/sim.json`, `.crsi/signals.jsonl`, `.crsi/harness/`, and `.crsi/evals/`.
2. **No full-task replays and no held-out `eval` split:** Re-running real engineering tasks $N \times k \times 5$ times wastes tokens. Verification uses **fast, cheap micro-evals** (deterministic unit/smoke tests at 0 LLM tokens + tiny targeted reproducer probes for behavioral rules) paired with **delayed real-world backfilling** from passive telemetry.
3. **On-demand & lazy execution:** Normal coding incurs **zero extra LLM tokens**. Lightweight hooks passively log friction signals; the Evaluator/Triage step runs only when invoked or when friction/model/harness-change thresholds trip, and consults the Proposer **only** when triage confirms a recurring or structural issue.
4. **Strict separation of two upgrade classes (`capability` vs. `behavioral`):**
   - **Capability upgrades** (reusable CLI tools, runtime inspectors, custom debuggers, hook API clients): durable across both model **and** harness upgrades, useful to **humans and all agents**, built **synchronously mid-turn (JIT)** when an agent hits a blocking capability gap, and placed in the **project's own Git-tracked directory** (e.g., `tools/` + `.agents/skills/<tool>/SKILL.md`).
   - **Behavioral upgrades** (agent rules, prompt guidance, completion gate scripts): often model- or harness-sensitive, evolved **asynchronously / on-demand** (deferred until end-of-turn or manual `/crsi`), isolated in a gitignored `.crsi/` directory with its own internal Git repo (`.crsi/harness/.git`), and synced to enabled harness targets.
5. **CLI-first tools & portable gate scripts:** Every generated capability tool is a standalone executable CLI script (callable directly from your terminal at zero LLM cost), with `SKILL.md` as an open-standard wrapper readable by both Antigravity and DSH. Every evolved completion gate script uses one portable stdin-JSON → stdout-JSON contract usable by both Antigravity `hooks.json` and DSH Cordis plugins.
6. **Strict SIM isolation:** Only Triage, Proposer, and Selector read `.crsi/sim.json`. Task-solving agents never see SIM; they only see the clean retained harness.

---

## 2. Repository & Multi-Harness Layout

This repository lives at `/home/tunaflsh/sim-harness`.

```text
/home/tunaflsh/sim-harness/
├── DESIGN.md                              # This specification
├── README.md                              # User-facing documentation (not read by agent)
├── install.sh                             # Installs Antigravity plugin symlink (+ DSH setup instructions/link)
├── core/                                  # 100% harness-agnostic Python 3.10+ stdlib engine
│   ├── __init__.py
│   ├── config.py                          # Loads/validates <project>/.crsi/crsi.yaml (or crsi.json)
│   ├── sim_store.py                       # SIM ledger CRUD, root-cause merging, aliases, backfill
│   ├── harness_vcs.py                     # Internal git (.crsi/harness/.git), rollback, multi-target sync
│   ├── signals.py                         # Unified friction log (.crsi/signals.jsonl), thresholds & cooldown
│   ├── eval_runner.py                     # Tier-1 deterministic verifier (syntax, schema, allowlist, smoke tests)
│   ├── crsi_cli.py                        # Harness-agnostic CLI (init, status, note, log-signal, check-trigger, apply, rollback, verify)
│   └── prompts/                           # Canonical harness-agnostic prompt templates
│       ├── triage.md                      # Backfills real-world outcomes + gates Proposer
│       ├── proposer.md                    # Reads full SIM + traces, emits surgical candidate patch(es)
│       └── selector.md                    # Tier-2 LLM pre-screen & Tier-3 final decision
├── adapters/
│   ├── antigravity/                       # Antigravity plugin bundle (symlinked to ~/.gemini/config/plugins/sim-harness)
│   │   ├── plugin.json                    # Antigravity plugin manifest (strict allowed fields only)
│   │   ├── hooks.json                     # PostToolUse, SessionStart, Stop -> thin Python wrappers calling core/
│   │   ├── hooks/
│   │   │   ├── post_tool.py               # Translates Antigravity camelCase stdin -> core/signals.py
│   │   │   ├── session_start.py           # Detects model/harness switch & pending suggestions -> injectSteps
│   │   │   └── stop.py                    # Evaluates thresholds + cooldown -> suggest or ConversationService auto
│   │   ├── skills/
│   │   │   └── crsi/SKILL.md              # /crsi slash command & skill entry point
│   │   ├── agents/
│   │   │   ├── triage.md                  # References/mirrors core/prompts/triage.md
│   │   │   ├── proposer.md                # References/mirrors core/prompts/proposer.md
│   │   │   └── selector.md                # References/mirrors core/prompts/selector.md
│   │   └── workflows/
│   │       ├── workflow_evolve.py         # Antigravity run_workflow: Deferred Triage -> Proposer -> Selector -> SIM
│   │       └── workflow_jit_tool.py       # Antigravity run_workflow: Synchronous mid-turn JIT capability builder
│   └── dsh/                               # DeepSeek Harness (Cordis) adapter
│       ├── package.json                   # Cordis plugin package (`dsh-plugin-sim-harness`)
│       ├── tsconfig.json
│       ├── src/
│       │   └── index.ts                   # Thin Cordis plugin: hooks tool/turn events -> core/crsi_cli.py, runs portable gates
│       ├── skills/
│       │   └── crsi/SKILL.md              # Open-standard SKILL.md for DSH agents invoking core/crsi_cli.py + headless flows
│       └── README.md                      # How to enable in DSH (`npx @deepseek-ai/dsh` / Cordis plugin config)
└── tests/
    ├── test_sim_store.py
    ├── test_harness_vcs.py
    ├── test_signals_and_hooks.py
    ├── test_eval_runner.py
    ├── test_cli_e2e.py
    └── fixtures/
        └── toy_project/                   # Minimal sample git repo for deterministic end-to-end tests
```

### `adapters/antigravity/plugin.json` Contract
Use **only** Antigravity's supported top-level manifest keys (unknown fields are silently discarded):
- `name`: `"sim-harness"`
- `displayName`: `"SIM Harness (CRSI + Self-Improvement Memory)"`
- `description`: Concise description of portable, project-scoped continual harness & tool improvement with SIM.
- `version`: `"0.1.0"`
- `suggestedPrompts`: 3 starter prompts (`/crsi init`, `/crsi`, `/crsi audit`).

---

## 3. Target Project Layout & Multi-Harness VCS Boundary

When `/crsi init` (or `crsi_cli.py init`) runs in a target project `<project>/`:

```text
<project>/
├── .git/info/exclude                # Automatically appends `.crsi/` (leaves project .gitignore untouched)
├── .crsi/                           # Local, gitignored CRSI state — SHARED by Antigravity, DSH, etc.
│   ├── crsi.yaml                    # Project config: enabled harness targets, triggers, budgets, allowlist
│   ├── sim.json                     # Unified Self-Improvement Memory ledger (tracks harness + model provenance)
│   ├── signals.jsonl                # Unified friction & model/harness-change log (JSONL)
│   ├── state.json                   # Cooldown timestamps, last_evaluated_signal_line, staged_rev, last_harness
│   ├── harness/                     # Self-contained Git repo (.crsi/harness/.git) for behavioral harness
│   │   ├── rules.md                 # Shared behavioral guidance (portable across harnesses)
│   │   ├── harness_rules/           # Optional harness-specific behavioral addenda
│   │   │   ├── antigravity.md
│   │   │   └── dsh.md
│   │   ├── skills/<name>/SKILL.md   # Evolved behavioral skills (open SKILL.md standard)
│   │   └── gates/                   # Portable executable gate scripts (stdin JSON -> stdout JSON)
│   ├── evals/                       # Micro-eval regression suite
│   │   ├── deterministic/           # 0-token unit/smoke tests for gates & capability tools
│   │   └── probes/                  # Tiny JSON single-turn LLM reproducer probes for rules/skills
│   └── runs/                        # Per-run artifacts (candidate patches, selector verdicts, logs)
├── AGENTS.md                        # Optional shared rules sync target (managed ONLY inside fenced markers)
├── tools/                           # Default `capability_tools_dir` (TRACKED in project Git — universal!)
│   └── <evolved-tool>               # CLI-first reusable utilities (human + Antigravity + DSH callable)
└── .agents/                         # Antigravity + open-skill workspace customizations
    ├── rules/crsi-evolved.md        # Antigravity synced rules (shared + antigravity.md)
    ├── skills/<tool-or-skill>/      # Open-standard SKILL.md wrappers (readable by Antigravity & DSH)
    └── hooks.json                   # Antigravity hooks merged safely (namespaced `crsi-gate-*` only)
```

### Multi-Harness Sync & VCS Safety Rules
1. **`/crsi init` uses `.git/info/exclude`** to ignore `.crsi/` so the project's tracked `.gitignore` is never dirtied.
2. **Managed fenced block for `AGENTS.md`:** When syncing shared rules to a root `AGENTS.md` (read natively by DSH, Antigravity, Codex, etc.), `harness_vcs.py` updates **only** content between `<!-- CRSI:START -->` and `<!-- CRSI:END -->` markers—preserving all hand-written project documentation outside those markers. (Projects can also disable root `AGENTS.md` syncing if they prefer `.agents/rules/crsi-evolved.md` only.)
3. **Safe hook merging for Antigravity:** When syncing evolved `gates/` into `<project>/.agents/hooks.json`, never clobber user-authored hooks. Only manage hook entries prefixed with `crsi-gate-`.
4. **Portable Gate Script Contract:** Every gate script in `.crsi/harness/gates/` accepts camelCase JSON on `stdin` (`{cwd, event, toolCall?, terminationReason?, continuationActive?, harness?, modelName?}`) and prints JSON on `stdout` (`{decision: "allow"|"continue"|"deny", reason?: "..."}`). Both Antigravity's `hooks.json` and DSH's Cordis plugin invoke the exact same gate scripts.
5. **Capability tools (`kind: "capability"`):** Built and smoke-tested inside an isolated branch/copy first. Only after Selector acceptance are they copied into `<project>/<capability_tools_dir>/` (plus `<project>/.agents/skills/<tool>/SKILL.md`), ready for the user to commit normally. Rejected builds never touch the working tree.

---

## 4. Configuration Schema (`.crsi/crsi.yaml` or `.crsi/crsi.json`)

```yaml
version: 1
project_name: "my-project"
domain: "backend-python"                  # Free-text provenance label stored in SIM

targets:
  antigravity:
    enabled: true
    rules_file: ".agents/rules/crsi-evolved.md"
    skills_dir: ".agents/skills"
    hooks_file: ".agents/hooks.json"
  dsh:
    enabled: true
    agents_md_file: "AGENTS.md"           # Managed inside <!-- CRSI:START --> ... <!-- CRSI:END -->
    sync_agents_md: false                 # Opt-in true to auto-update root AGENTS.md on apply
    skills_dir: ".agents/skills"          # Shared open SKILL.md directory
    gates_dir: ".crsi/harness/gates"      # Read directly by dsh-plugin-sim-harness

paths:
  capability_tools_dir: "tools"           # Project-tracked dir for JIT capability CLIs
  capability_skills_dir: ".agents/skills" # Open SKILL.md wrappers for capability tools
  behavioral_allowlist:                   # Only paths inside .crsi/harness/ behavioral Proposer may edit
    - "rules.md"
    - "harness_rules/**"
    - "skills/**"
    - "gates/**"

triggers:
  mode: "suggest"                         # "manual" | "suggest" | "auto"
  jit_mode: "ask"                         # "auto" | "ask" | "defer" (for mid-turn capability requests)
  apply_mode: "stage"                     # "auto_sync" | "stage" (stage requires `/crsi apply`)
  min_recurring_failures: 3               # Same error/tool signature before tripping threshold
  min_total_signals: 6                    # Total friction signals since last run
  trigger_on_model_change: true           # Trip triage/audit when modelName changes vs sim.json
  trigger_on_harness_change: true         # Trip triage/audit when switching e.g. Antigravity <-> DSH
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

Faithfully implements Appendix D.3 of arXiv:2611.18856, extended with `kind` (`"capability"` vs. `"behavioral"`), `scope` (`"shared"` | `"antigravity"` | `"dsh"`), `harness` + `model` provenance, and delayed `real_world_outcome` backfilling:

```json
{
  "version": 1,
  "next_id": 3,
  "last_harness": "antigravity",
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
      "scope": "shared",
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
          "harness": "antigravity",
          "model": "gemini-4-neon",
          "timestamp": "2026-11-29T06:00:00Z",
          "real_world_outcome": "helped",
          "real_world_notes": "Used cleanly across both Antigravity and DSH sessions with 0 tool errors."
        }
      ]
    },
    {
      "id": "P2",
      "name": "Agent skips protobuf codegen before running pytest",
      "kind": "behavioral",
      "scope": "shared",
      "status": "mitigated",
      "opened_round": 2,
      "attempts": [
        {
          "round": 2,
          "sample": 1,
          "mode": "deferred",
          "accepted": true,
          "backfilled": false,
          "what": "Added portable Stop gate gates/check_proto_sync.py blocking completion when .proto is newer than generated _pb2.py",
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
          "harness": "dsh",
          "model": "deepseek-reasoner",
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

---

## 6. Two-Speed Execution Architecture

### Mode A: Deferred Behavioral Optimization (`/crsi`, `/crsi audit`, or Hook-Triggered)

```text
[Normal Coding — in Antigravity OR DSH]
   └── Adapter hooks (0 LLM tokens) call `core/crsi_cli.py log-signal`
         └── appends to .crsi/signals.jsonl (tagged with harness + model)
         └── on turn end, calls `core/crsi_cli.py check-trigger`:
               • manual  -> no-op
               • suggest -> inject one-line user notice (Antigravity user_markdown / DSH notice)
               • auto    -> Antigravity: spawn async background conversation via ConversationService
                            DSH: optional headless trigger (`dsh --profile headless`) or degrade to suggest

[On-Demand Run — Antigravity `workflow_evolve.py` via `run_workflow` (or DSH skill driver)]
   Step 1 — Backfill & Triage (`core/prompts/triage.md`, 1 LLM call)
      • Reads: recent signals.jsonl, relevant transcript slices, full sim.json, current harness summary
      • Backfills `real_world_outcome` (`helped` | `neutral` | `regressed`) on un-backfilled SIM attempts
      • Decides: `should_propose: bool` + prioritized problem(s) (or model/harness-switch prune list in `audit`)
      • If `should_propose == false`: save backfilled sim.json and EXIT immediately (0 proposer/selector cost)

   Step 2 — Targeted Proposer (`core/prompts/proposer.md`, 1 LLM call, full SIM in prompt)
      • Follows all 8 Appendix D.2 rules + Rule 9 (capability vs behavioral & cross-harness scope)
      • Prefers deterministic portable gates/tools over prose rules, and `scope: "shared"` over harness-specific hacks
      • Outputs k <= 2 structured candidate specs: target `problem_id` or new name, `scope`, rationale,
        file edits, new minimal reproducer micro-eval, and `predicted[]` check IDs

   Step 3 — 3-Stage Selector
      • Tier 1 (Deterministic, 0 tokens, `core/eval_runner.py`):
          - Applies candidate patch inside an isolated copy / branch
          - Checks path allowlist, YAML/JSON/SKILL.md frontmatter syntax, Python/shell syntax
          - Runs deterministic unit & smoke tests (`.crsi/evals/deterministic/`)
          - Immediately drops failing candidates
      • Tier 2 (LLM Selector Pre-Screen, `core/prompts/selector.md`, 1 call with full SIM + surviving diffs):
          - Evaluates complexity, bloat, safety, regression risk, harness portability, and past SIM failures
          - If surviving edit is purely deterministic (gate/tool only) and Tier 1 proved it, Selector
            may accept/reject directly here without running Tier 3!
      • Tier 3 (Targeted LLM Micro-Probes, only if rules/skills changed & passed Tier 2):
          - Runs only relevant micro-probes (`.crsi/evals/probes/`, capped at `max_micro_probes`)
            in parallel, injecting candidate `rules.md` + skill index directly into probe prompts
          - Selector compares `predicted` vs `fixed`/`missed` and picks winner or rejects all (`H_{t+1} = H_t`)

   Step 4 — Commit, Record SIM, Sync/Stage
      • If accepted:
          - Commit winning files to `.crsi/harness/.git`
          - Record attempt in `.crsi/sim.json` (with `harness`, `model`, `backfilled: false`)
          - If `apply_mode == "auto_sync"`: sync to all enabled targets in `crsi.yaml`
          - If `apply_mode == "stage"`: save staged revision in `.crsi/state.json` and print diff summary
```

### Mode B: Synchronous Mid-Turn JIT Capability Tool Synthesis (`/crsi build-tool "<spec>"`)

Triggered mid-turn by a working agent (in Antigravity or DSH) or explicitly by the user when a **reusable project capability** is missing (e.g., runtime inspector, custom debugger, IPC/DB probe).

```text
[Mid-Turn Call — Antigravity `workflow_jit_tool.py` via `run_workflow` (or DSH skill workflow)]
   Step 1 — Fast Triage + SIM Lookup
      • Checks `.crsi/sim.json` (all `kind: "capability"` entries) and existing `<capability_tools_dir>/`
      • If an existing tool already covers the need -> returns its path + `--help` immediately (0 build cost)
      • If request is a one-off probe (not reusable across tasks) -> declines cleanly so agent runs a one-liner
      • If `jit_mode == "defer"` -> logs high-priority capability request to `signals.jsonl` and returns
      • (If `jit_mode == "ask"` -> asks user for 1-line confirmation before building)

   Step 2 — Focused Tool Builder (Proposer in JIT mode, isolated branch/copy, k = 1)
      • Reads full SIM (avoids prior failed approaches on this OS/runtime)
      • Builds:
          1. Executable CLI tool in `<capability_tools_dir>/<tool-name>` (`--help`, clean exit codes, JSON flag)
          2. Concise open-standard `<capability_skills_dir>/<tool-name>/SKILL.md` (usable by Antigravity & DSH)
          3. Deterministic smoke test in `.crsi/evals/deterministic/test_<tool>.py`
      • Runs Tier 1 deterministic smoke test inside the isolated branch/copy (at most `jit_max_fix_retries: 1`)

   Step 3 — Fast Selector (Tier 1 + Tier 2 LLM code/safety review; no Tier 3 LLM probes)
      • Reviews code safety (no destructive defaults, clean error handling), CLI ergonomics, test quality

   Step 4 — Immediate Handoff
      • Copies accepted tool + `SKILL.md` into the project workspace (tracked by project Git)
        and smoke test into `.crsi/evals/deterministic/`
      • Records `kind: "capability"`, `scope: "shared"` entry in `.crsi/sim.json` (`backfilled: false`)
      • Returns tool path and example command immediately so the working agent can invoke it in its next tool call
```

---

## 7. Prompt Rules Embedded in `core/prompts/proposer.md` & `selector.md`

Encode all 8 rules from Appendix D.2 of arXiv:2611.18856, plus Rule 9 for capability/behavioral and cross-harness provenance:

1. Treat SIM entries as prior experience, with flexibility to choose a different edit.
2. Check the `domain`, `kind`, `scope`, `harness`, and `model` provenance behind each entry.
3. Start with an existing diagnosis (`P#`) when it explains the current failure.
4. Reuse the rationale and reassess the edit after a task-distribution, model, or harness change.
5. Revise, replace, or remove a harness modification when new evidence warrants it (actively fight prompt bloat).
6. Revisit a previously failed direction only when new evidence (e.g., a new model/harness or fixed dependency) justifies it.
7. Create a new problem entry only when existing diagnoses do not explain the failure.
8. Give task-specific evidence more weight in similar settings and less when both codebase area and model/harness changed.
9. **Capability vs. Behavioral & Cross-Harness Rule:** On model or harness switches, preserve `kind: "capability"` tools (only verify or repair their smoke tests); prefer `scope: "shared"` fixes (`rules.md`, portable `gates/`, open `SKILL.md`) over harness-specific hacks; aggressively audit and prune stale `kind: "behavioral"` workarounds from older models or other harnesses.

---

## 8. Harness Adapter Specifications

### 8.1 Antigravity Adapter (`adapters/antigravity/`)
1. **Strict no-op outside initialized projects:** Every hook script (`post_tool.py`, `session_start.py`, `stop.py`) reads camelCase JSON on `stdin`. If `<cwd>/.crsi/crsi.yaml` (or `crsi.json`) does not exist, immediately print `{}` and exit `0` in <20ms.
2. **Hook contracts:**
   - `PostToolUse` outputs `{}`.
   - `SessionStart` outputs `{"injectSteps": [{"systemMessage": {"systemMessage": "...", "metadata": {"user_markdown": "..."}}}]}` or `{}`.
   - `Stop` checks `continuationActive` to prevent loops; in `auto` mode attempts `ConversationService/CreateConversation` if `ANTIGRAVITY_LS_ADDRESS` & `ANTIGRAVITY_CSRF_TOKEN` are present, gracefully falling back to writing a pending notice in `.crsi/state.json` if unavailable (hook timeout $\le 5\text{s}$).
3. **`run_workflow` module imports:** `run_workflow` scripts do not auto-import local modules. `workflow_evolve.py` and `workflow_jit_tool.py` must add the repository root / `core/` to `sys.path` via `Path(__file__).resolve()` (or invoke `core/crsi_cli.py` via `subprocess`).
4. **Structured `finish` schemas:** Every `agent(...)` call in `run_workflow` passes a strict JSON `schema` dict.
5. **Single source of truth for prompts:** Keep `adapters/antigravity/agents/*.md` synchronized with `core/prompts/*.md` (verified by a unit test so they never drift).

### 8.2 DSH (DeepSeek Harness / Cordis) Adapter (`adapters/dsh/`)
1. **Thin Cordis plugin (`adapters/dsh/src/index.ts`):**
   - Subscribes to DSH tool/turn lifecycle events and shells out to `python3 <repo>/core/crsi_cli.py log-signal --harness dsh ...` and `check-trigger --harness dsh ...` (strict no-op when `.crsi/` is absent).
   - Executes portable gate scripts in `<cwd>/.crsi/harness/gates/` using the same stdin-JSON → stdout-JSON gate contract.
   - Because DSH's exact Cordis event hook names evolve quickly across releases, isolate all Cordis event bindings behind a small typed adapter interface in `src/index.ts` (clearly documented in `adapters/dsh/README.md` with configurable event names) so updating DSH API bindings never touches `core/`.
2. **Open-Standard Skill (`adapters/dsh/skills/crsi/SKILL.md`):**
   - Gives any DSH agent (even without the TypeScript Cordis plugin installed!) full access to `core/crsi_cli.py` (`init`, `status`, `note`, `apply`, `rollback`, `verify`, `prepare-triage`) and the exact Triage / Proposer / Selector / JIT Tool procedures using `core/prompts/*.md`.
3. **Shared `AGENTS.md` + `.agents/skills/`:**
   - DSH reads `AGENTS.md` and open `SKILL.md` files directly, so evolved shared rules and JIT capability tools work seamlessly across both Antigravity and DSH.

### 8.3 Extending to Any Additional Harness (Claude Code, Codex CLI, Gemini CLI, Cursor, OpenCode, etc.)
To keep `core/` permanently harness-agnostic, **do not hardcode** a fixed two-harness enum in `sim_store.py`, `signals.py`, or `harness_vcs.py`:
- `harness` and `scope` fields accept `"shared"` or any lowercase harness slug (e.g., `"antigravity"`, `"dsh"`, `"claude-code"`, `"codex"`, `"cursor"`).
- `harness_vcs.py` syncs declaratively from the `targets.<name>` map in `crsi.yaml` using three generic target sync primitives:
  1. `rules_file` (managed standalone file like `.agents/rules/crsi-evolved.md`),
  2. `fenced_markdown_file` (managed `<!-- CRSI:START --> ... <!-- CRSI:END -->` block inside `AGENTS.md`, `CLAUDE.md`, etc.),
  3. `skills_dir` (open-standard `SKILL.md` directories) and optional `hooks_file` / `gates_dir`.
- Adding a future harness requires only a new `adapters/<harness>/` directory (hook/plugin glue calling `core/crsi_cli.py` + optional runner wrapper) and a `targets.<harness>` entry in `crsi.yaml`.

---

## 9. Unified CLI & `/crsi` Command Interface

Both `core/crsi_cli.py` (callable directly by humans, DSH, or Antigravity scripts) and `/crsi` expose:

| Command | Behavior |
|---|---|
| `init` | Initializes `.crsi/` (`crsi.yaml`/`.json`, `sim.json`, `harness/.git`, `evals/`), adds `.crsi/` to `.git/info/exclude`. |
| `triage` (default `/crsi`) | Runs Deferred mode: Backfill → Triage → optional Proposer → 3-stage Selector → Stage/Sync. |
| `build-tool "<spec>"` | Runs JIT Synchronous mode mid-turn to build & smoke-test a reusable CLI tool + `SKILL.md`. |
| `audit` | Cross-model / cross-harness audit: challenges/prunes stale `behavioral` entries, verifies `capability` smoke tests. |
| `note "<text>"` | Appends a manual friction note or real-world outcome observation to `.crsi/signals.jsonl`. |
| `status` | Shows SIM problems (`P#`, `kind`, `scope`, `harness`, `model`, `status`, `real_world_outcome`), pending signals, staged diff. |
| `apply` | Syncs staged `.crsi/harness/` commit to all enabled harness targets (`.agents/` and optionally `AGENTS.md` fenced block). |
| `rollback [rev]` | Reverts `.crsi/harness/.git` to a previous commit and re-syncs all enabled targets cleanly. |
| `log-signal` / `check-trigger` | Internal fast CLI subcommands invoked by both Antigravity and DSH hooks (0 LLM tokens). |

---

## 10. Implementation & Verification Acceptance Criteria

1. **Zero Mandatory Python Dependencies:** All `core/*.py` and `adapters/antigravity/hooks/*.py` run on **Python 3.10+ standard library only** (support `crsi.json` natively and a clean stdlib YAML subset parser or optional PyYAML fallback for `crsi.yaml`, with zero mandatory `pip install`).
2. **Adapter Manifest & Schema Validation:**
   - `adapters/antigravity/plugin.json` validates strictly against Antigravity's allowed top-level fields.
   - `adapters/antigravity/hooks.json` matches Antigravity's `PostToolUse`, `SessionStart`, and `Stop` schemas.
   - `adapters/dsh/package.json` and `adapters/dsh/src/index.ts` are well-formed TypeScript with isolated Cordis bindings and a working `adapters/dsh/skills/crsi/SKILL.md`.
   - `install.sh` cleanly symlinks `adapters/antigravity` to `~/.gemini/config/plugins/sim-harness` (with `--uninstall` and `--dry-run`) and prints DSH setup instructions.
3. **Unit Tests (`pytest tests/`):**
   - `test_sim_store.py`: Creating problems, appending attempts with `harness` + `model` provenance, deterministic root-cause merging & `aliases`, `kind`/`scope` filtering, and `real_world_outcome` backfilling.
   - `test_harness_vcs.py`: Initializing `.crsi/harness/.git`, `.git/info/exclude` idempotency, committing snapshots, safe Antigravity `hooks.json` namespace merging (preserving user hooks), safe `AGENTS.md` fenced-block syncing (preserving user prose outside `<!-- CRSI:START/END -->`), and clean rollback across all enabled targets.
   - `test_signals_and_hooks.py`: Feeding Antigravity camelCase JSON payloads on `stdin` to all 3 hook scripts plus DSH CLI `log-signal`/`check-trigger` calls—verifying strict `<20ms` no-op when uninitialized, error logging, model- and harness-switch detection, threshold + cooldown + `continuationActive` loop guard, and graceful fallback when `ANTIGRAVITY_LS_ADDRESS` is unset.
   - `test_eval_runner.py`: Allowlist enforcement, invalid `SKILL.md`/JSON rejection, deterministic test timeout handling, portable gate script contract check, and micro-probe pattern scoring.
   - Prompt-sync test asserting `adapters/antigravity/agents/*.md` stay aligned with `core/prompts/*.md`.
4. **End-to-End Fixture Test (`test_cli_e2e.py`):**
   - Uses `tests/fixtures/toy_project/` (a real temporary Git repo):
     - Runs `core/crsi_cli.py init` and verifies `git status` stays completely clean.
     - Simulates friction signals from **both** `"antigravity"` and `"dsh"` harnesses, verifying unified logging, harness-switch detection, and cooldown.
     - Runs a mock behavioral update → Tier 1 verification → stage → `apply` (verifying both `.agents/` and `AGENTS.md` fenced sync) → `rollback` (verifying clean restore without touching user `AGENTS.md` prose or user hooks).
     - Simulates a JIT capability tool promotion → verifies executable CLI + open `SKILL.md` land in tracked `tools/` and `.agents/skills/`, and SIM records `kind: "capability"`, `scope: "shared"`.
     - Verifies `workflow_evolve.py` and `workflow_jit_tool.py` pass Python AST checks and resolve `core/` imports from any working directory.
