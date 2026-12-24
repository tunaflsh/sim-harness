import { TOOL_GATE_MODES, VCS_MODES } from "../config.js";
import { ON_PUSHED_MODES } from "../git/types.js";
import { VERDICTS } from "../ledger/types.js";
export const SIM_TOOL_NAMES = [
    "summary",
    "find",
    "check_tools",
    "record",
    "propose",
    "select",
    "archive",
    "consolidate",
    "init",
];
export const READ_ONLY_SIM_TOOLS = new Set([
    "summary",
    "find",
]);
const CWD_PROP = {
    type: "string",
    description: "Workspace/project directory.",
};
export const SIM_TOOL_DEFINITIONS = [
    {
        name: "summary",
        description: "Print the SIM briefing of rules, repo recording/tooling policies, and accepted problems (full when within budget, 1-line index when over). " +
            "Call at task start and after compaction; pass extra_cwds for multi-repo sessions to avoid repeating shared rules, and include_queue=true only as a coordinator reviewing pending Q# entries.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                extra_cwds: {
                    type: "array",
                    items: { type: "string" },
                    description: "Additional SIM workspace directories to include in one briefing (prints shared rules once followed by each workspace's policies and problems).",
                },
                include_queue: {
                    type: "boolean",
                    description: "Coordinator only: append pending Q# entries.",
                },
            },
            required: ["cwd"],
        },
    },
    {
        name: "find",
        description: 'Search accepted SIM problems by query or verdicts, or pass id (e.g. "P1,P3" or "Q1") for full attempts, files, evidence, lineage, and live Git commit details. ' +
            "Do not combine id with query or verdicts.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: {
                    type: "string",
                    description: 'Exact P# or Q# ID, or comma-separated IDs like "P1,P3".',
                },
                query: { type: "string", description: "Space-separated terms; all must match." },
                verdicts: {
                    type: "array",
                    items: { type: "string", enum: [...VERDICTS] },
                    description: "Match any of these verdicts.",
                },
                include_archived: {
                    type: "boolean",
                    description: "Include archived problems in search results.",
                },
            },
            required: ["cwd"],
        },
    },
    {
        name: "check_tools",
        description: "Tools and skills validator plus worker-draft manager. " +
            "Mode 1 — Read-only check (default, all agents): verifies tools_dir coverage, validates every <skills_dir>/*/SKILL.md frontmatter including standalone skills, and reports pending or invalid drafts in .sim/skill-drafts/. " +
            "Mode 2 — Draft acceptance or dismissal (top-level coordinators only): pass promote=true (optionally with skill) to publish valid drafts into <skills_dir>/<name>/SKILL.md, or dismiss=true with skill to delete a draft. " +
            "Solo agents and coordinators edit <skills_dir>/<name>/SKILL.md directly without drafting; subagents and workers draft in .sim/skill-drafts/<name>.md and never pass promote or dismiss.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                promote: {
                    type: "boolean",
                    description: "Coordinator only: publish all valid drafts in .sim/skill-drafts/ (or single skill if set) into <skills_dir>/<name>/SKILL.md and delete promoted drafts. Exclusive with dismiss.",
                },
                dismiss: {
                    type: "boolean",
                    description: "Coordinator only: delete a single draft named by skill from .sim/skill-drafts/. Requires skill; exclusive with promote.",
                },
                skill: {
                    type: "string",
                    description: "Single draft stem (without .md) for promote=true or dismiss=true; cannot be passed in read-only mode.",
                },
                strict: { type: "boolean", description: "Fail on undocumented tools or invalid skills even in warn or off mode." },
            },
            required: ["cwd"],
        },
    },
    {
        name: "record",
        description: "Record experiment attempts in SIM memory across three modes. " +
            "Mode 1 — Stage Q# (default, safe for subagents, workers, and delayed feedback): omit promote with id='P#' or name and what to stage into .sim/queue.json without touching .sim/ledger.json or Git. " +
            "Mode 2 — 1-step record (solo agents and top-level coordinators): commit code first unless backfill=true, then pass promote=true with id='P#' or name, what, observed, and verdict to write and auto-commit .sim/ledger.json in one call with no follow-up summary or manual ledger commit. " +
            "Mode 3 — Review queued Q# (top-level coordinators): pass id='Q#' with promote=true, dismiss=true, or continue=true to land/drop Git commits and finalize or discard Q#. " +
            "Keep one specific root cause per P# and one focused attempt per call: never dump unrelated fixes or wave/milestone changelogs into a catch-all P# or bundle them together, and record failed or reverted hypotheses as separate verdict='falsified' attempts. " +
            "Subagents, workers, and internal coordinators must never pass promote=true or dismiss=true.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: {
                    type: "string",
                    description: "Mode 1/2: existing P# to append to when sharing the exact same root cause, exclusive with name; do not dump unrelated fixes into a catch-all P#. Mode 3: queued Q# ID to promote, dismiss, or continue.",
                },
                name: {
                    type: "string",
                    description: "Mode 1/2: specific root-cause title for a new P#, not a wave or milestone changelog, exclusive with P# id. Mode 3: override title when promoting Q#.",
                },
                what: {
                    type: "string",
                    description: "Mode 1/2 only: 1-2 sentence summary of one focused attempt and why; do not bundle unrelated fixes or wave changelogs.",
                },
                predicted: { type: "string", description: "Mode 1/2 only: predicted outcome when awaiting delayed feedback." },
                observed: {
                    type: "string",
                    description: "Self-contained observed outcome without transient Q# references. Required for Mode 2 promote=true, and for Mode 3 if missing on Q#.",
                },
                verdict: {
                    type: "string",
                    enum: [...VERDICTS],
                    description: "Evaluated verdict; record failed or reverted hypotheses as separate falsified attempts instead of burying them inside fixed or partial. Falsified defaults reverted=true. Required for Mode 2 promote=true, and for Mode 3 if missing on Q#.",
                },
                reverted: {
                    type: "boolean",
                    description: "Whether changes were reverted; defaults to true for falsified, false otherwise.",
                },
                files: { type: "array", items: { type: "string" }, description: "Mode 1/2 only: repo-relative modified or inspected file paths." },
                evidence: {
                    type: "array",
                    items: { type: "string" },
                    description: "Mode 1/2 only: repo-relative paths to logs, diffs, or captures.",
                },
                commits: {
                    type: "array",
                    items: { type: "string" },
                    description: "Mode 1/2 only: Git commit SHA(s), verified against Git in a repo. Pass on backfill=true historical entries.",
                },
                timestamp: { type: "string", description: "Mode 1/2 only: ISO-8601 timestamp." },
                base_commit: {
                    type: "string",
                    description: "Mode 1/2 only: linear non-merge base commit; omit to auto-chain. Exclusive with backfill.",
                },
                tip_commit: {
                    type: "string",
                    description: "Mode 1/2 only: tip commit; defaults to HEAD. Exclusive with backfill.",
                },
                backfill: {
                    type: "boolean",
                    description: "Mode 1/2 only: historical or non-code entry with no live Git range; exclusive with base_commit and tip_commit.",
                },
                promote: {
                    type: "boolean",
                    description: "Solo/coordinator only (Mode 2 & Mode 3): accept into .sim/ledger.json, land or drop Git commits, and auto-commit .sim/ledger.json in tracked mode. Blocked inside active proposal batch worktrees.",
                },
                dismiss: {
                    type: "boolean",
                    description: "Coordinator only (Mode 3, Q#): dismiss Q# and drop unlanded commits without writing ledger. Exclusive with promote.",
                },
                continue: {
                    type: "boolean",
                    description: "Coordinator only (Mode 3, Q#): resume an in-progress cherry-pick, rebase, or revert conflict after resolving and staging with git add. Exclusive with on_pushed.",
                },
                on_pushed: {
                    type: "string",
                    enum: [...ON_PUSHED_MODES],
                    description: "How to drop commits already pushed to @{upstream}: 'revert' adds a revert commit; 'rewrite' resets or rebases local history and requires force-push.",
                },
                problem_id: {
                    type: "string",
                    description: "Mode 3 only (Q# review): override target P# problem ID; exclusive with name.",
                },
            },
            required: ["cwd"],
        },
    },
    {
        name: "propose",
        description: "Prepare 2-16 isolated linked-worktree proposal slots with a locked goal to compete approaches or multi-factor variants, or pass status=true to inspect batch readiness, pending Q# entries, and diff stats.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                status: {
                    type: "boolean",
                    description: "Inspect active batch status instead of creating worktrees.",
                },
                goal: {
                    type: "string",
                    description: "Problem statement and constraints locked on the batch; required unless status=true.",
                },
                count: {
                    type: "integer",
                    description: "Worktree count (2-16, default 3; use 2-5 for general comparisons and up to 16 for structured sweeps like fractional factorials).",
                },
                eval_cmd: {
                    type: "string",
                    description: "Reproducible benchmark, scoring harness, or verification command for the batch.",
                },
                baseline: {
                    type: "string",
                    description: "Observed baseline score or failure from eval_cmd before branching.",
                },
                setup_cmd: {
                    type: "string",
                    description: "Optional per-worktree setup command.",
                },
                batch_id: {
                    type: "string",
                    description: "Status-only target batch ID such as B1.",
                },
            },
            required: ["cwd"],
        },
    },
    {
        name: "select",
        description: "Promote one winning Q# from a proposal batch or dismiss all candidates, optionally recording falsified runners-up under the same shared P#, and clean up all batch worktrees and branches.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                batch_id: {
                    type: "string",
                    description: "Target batch ID; optional when only one batch is active.",
                },
                winner: {
                    type: "string",
                    description: "Winning Q# ID to promote; exclusive with dismiss_all.",
                },
                verdict: {
                    type: "string",
                    enum: VERDICTS.filter((v) => v !== "falsified"),
                    description: "Final verdict for winner (use dismiss_all plus falsified if no candidate passes).",
                },
                observed: {
                    type: "string",
                    description: "Self-contained observed outcome for winner without Q# references.",
                },
                problem_id: {
                    type: "string",
                    description: "Optional existing P# to attach the winner and all falsified candidates to; exclusive with name.",
                },
                name: {
                    type: "string",
                    description: "Optional problem-level title for the shared P# created by this batch; exclusive with problem_id.",
                },
                dismiss_all: {
                    type: "boolean",
                    description: "Dismiss all candidates and clean up batch worktrees; exclusive with winner.",
                },
                falsified: {
                    type: "array",
                    description: "Non-winning batch Q# entries to record as falsified.",
                    items: {
                        type: "object",
                        additionalProperties: false,
                        properties: {
                            id: { type: "string", description: "Non-winning batch Q# ID." },
                            observed: {
                                type: "string",
                                description: "Self-contained failure reason without Q# references.",
                            },
                        },
                        required: ["id", "observed"],
                    },
                },
            },
            required: ["cwd"],
        },
    },
    {
        name: "archive",
        description: "Hide an obsolete problem from default briefings, or pass archived=false to restore it.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: { type: "string", description: "P# problem ID." },
                archived: { type: "boolean", description: "True to archive (default), false to restore." },
            },
            required: ["cwd", "id"],
        },
    },
    {
        name: "consolidate",
        description: "Merge multiple related problems or re-scope a drifted problem into a new active P#, archiving sources with superseded_by pointers.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                sources: {
                    type: "array",
                    items: { type: "string" },
                    description: 'Source P# IDs to supersede, e.g. ["P1", "P3"] or ["P1"].',
                },
                name: { type: "string", description: "Title for the new active P#." },
            },
            required: ["cwd", "sources", "name"],
        },
    },
    {
        name: "init",
        description: "Create or update .sim/config.json without overwriting the ledger, sync SIM pointer blocks, warn on undocumented tools, and optionally install the staged pre-commit hook.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                tools_dir: {
                    type: "string",
                    description: 'Tool scripts/subprojects directory (default "tools"; "" disables tools_dir checks).',
                },
                skills_dir: {
                    type: "string",
                    description: 'Skills directory (default ".agents/skills").',
                },
                tool_gate_mode: { type: "string", enum: [...TOOL_GATE_MODES], description: 'Tool check mode (default "enforce").' },
                tools_ignore: {
                    type: "array",
                    items: { type: "string" },
                    description: "Globs in tools_dir to ignore.",
                },
                summary_budget_chars: { type: "integer", description: "Summary full-vs-index char budget (default 16000)." },
                vcs_mode: {
                    type: "string",
                    enum: [...VCS_MODES],
                    description: 'Default "tracked"; "local" excludes .sim/ via .git/info/exclude.',
                },
                sync_targets: {
                    type: "array",
                    items: { type: "string" },
                    description: 'Instruction files to sync (default ["AGENTS.md"]).',
                },
                queue_rule: {
                    type: "string",
                    description: 'Custom recording policy rendered in summary; "" restores the default.',
                },
                tool_rule: {
                    type: "string",
                    description: 'Custom tooling policy rendered in summary; "" restores the default.',
                },
                install_git_hook: {
                    type: "boolean",
                    description: "Install the staged pre-commit tool check into .git/hooks/pre-commit.",
                },
            },
            required: ["cwd"],
        },
    },
];
export const TOOL_BY_NAME = new Map(SIM_TOOL_DEFINITIONS.map((t) => [t.name, t]));
