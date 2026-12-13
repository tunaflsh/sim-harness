import { TOOL_GATE_MODES, VCS_MODES } from "../config.js";
import { ON_PUSHED_MODES } from "../git/types.js";
import { DEFAULT_QUEUE_RULE } from "../ledger/render.js";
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
        description: "Pull the SIM briefing of accepted problems, showing full attempts with inline short commit SHAs when within budget or a 1-line index when over budget. " +
            "Call once at task start and after compaction; do not re-call after recording your own entry. " +
            "Pending Q# entries are hidden by default; only top-level coordinators reviewing worker or delayed entries need include_queue=true. " +
            "Jump straight to git show <sha> from inline SHAs, or use find for keyword search and enriched P#/Q# details.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                tags: {
                    type: "array",
                    items: { type: "string" },
                    description: "Filter to problems carrying all specified tags, case-insensitive.",
                },
                include_queue: {
                    type: "boolean",
                    description: "Coordinator option: include pending Q# entries from workers or awaiting feedback. Solo agents using 1-step record do not need this.",
                },
            },
            required: ["cwd"],
        },
    },
    {
        name: "find",
        description: "Search accepted SIM problems by query, tags, verdicts, or include_archived, or pass id for exact P# or Q# details including full attempt history, files, predicted, evidence, lineage, and live Git commit metadata with changed files. " +
            'When summary already showed expanded entries, call find only for relevant IDs whose files or commit details you need, batching multiple IDs as "P1,P3"; do not combine id with query, tags, or verdicts.',
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: {
                    type: "string",
                    description: 'Exact P# or Q# ID, or comma-separated IDs like "P1,P3", for full details (also resolves archived P#s). Mutually exclusive with query, tags, and verdicts.',
                },
                query: { type: "string", description: "Space-separated search terms; all must match. Cannot combine with id." },
                tags: {
                    type: "array",
                    items: { type: "string" },
                    description: "Filter to problems carrying all specified tags, case-insensitive. Cannot combine with id.",
                },
                verdicts: {
                    type: "array",
                    items: { type: "string", enum: [...VERDICTS] },
                    description: "Filter to attempts matching any of these verdicts. Cannot combine with id.",
                },
                include_archived: {
                    type: "boolean",
                    description: "Include archived problems in search results (ignored when id is passed).",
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
            "Subagents, workers, and internal coordinators must never pass promote=true or dismiss=true.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: {
                    type: "string",
                    description: "Mode 1/2: existing P# to append to (reuse matching P# from summary; exclusive with name). Mode 3: queued Q# ID to promote, dismiss, or continue.",
                },
                name: {
                    type: "string",
                    description: "Mode 1/2: title for a new problem (exclusive with P# id). Mode 3: override title when promoting Q#.",
                },
                what: { type: "string", description: "Mode 1/2 only: 1-2 sentence summary of what was tried and why." },
                predicted: { type: "string", description: "Mode 1/2 only: predicted outcome when awaiting delayed feedback." },
                observed: {
                    type: "string",
                    description: "Self-contained observed outcome without transient Q# references. Required for Mode 2 promote=true, and for Mode 3 if missing on Q#.",
                },
                verdict: {
                    type: "string",
                    enum: [...VERDICTS],
                    description: "Evaluated verdict; falsified defaults reverted=true. Required for Mode 2 promote=true, and for Mode 3 if missing on Q#.",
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
                tags: { type: "array", items: { type: "string" }, description: "Tags to attach on new attempts or append on Q# promotion." },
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
        description: "Prepare isolated linked-worktree proposal batches with a locked goal, or pass status=true to inspect batch readiness, pending Q# metadata, and diff stats. " +
            'Worktrees resolve from untracked git config --local sim.proposeDir > SIM_PROPOSE_DIR > git config --global sim.proposeDir > <tmpdir> default, using ".sim/worktrees" in-repo or sim-<project>-<hash>/ under external mounts and <tmpdir>.',
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                status: {
                    type: "boolean",
                    description: "Return batch status, pending Q# metadata, and diff stats instead of preparing worktrees. Ignores all other parameters except batch_id.",
                },
                goal: {
                    type: "string",
                    description: "Problem statement and constraints locked on the batch for workers and Selector; required unless status is true.",
                },
                count: {
                    type: "integer",
                    description: "Number of linked worktrees to create (2..5, default 3).",
                },
                eval_cmd: {
                    type: "string",
                    description: "Verification or Mock E2E command recorded on the batch.",
                },
                baseline: {
                    type: "string",
                    description: "Observed failure when running eval_cmd on base_commit before branching.",
                },
                setup_cmd: {
                    type: "string",
                    description: "Optional per-worktree dependency setup command.",
                },
                batch_id: {
                    type: "string",
                    description: "Status-only: target proposal batch ID such as B1.",
                },
            },
            required: ["cwd"],
        },
    },
    {
        name: "select",
        description: "Pick one winning Q# candidate from a proposal batch or dismiss all candidates. Automatically promotes the winner, records optional falsified entries, dismisses remaining candidates, and cleans up all batch worktrees and branches.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                batch_id: {
                    type: "string",
                    description: "Target proposal batch ID such as B1; optional when only one batch is active.",
                },
                winner: {
                    type: "string",
                    description: "Winning Q# ID from the batch to promote onto the primary branch; mutually exclusive with dismiss_all.",
                },
                verdict: {
                    type: "string",
                    enum: [...VERDICTS],
                    description: "Final evaluated verdict for winner.",
                },
                observed: {
                    type: "string",
                    description: "Self-contained observed outcome for winner without transient Q# references.",
                },
                dismiss_all: {
                    type: "boolean",
                    description: "Dismiss every candidate in the batch and clean up all worktrees; mutually exclusive with winner.",
                },
                falsified: {
                    type: "array",
                    description: "Optional non-winning Q# entries in the batch to record as falsified instead of silently dismissing.",
                    items: {
                        type: "object",
                        additionalProperties: false,
                        properties: {
                            id: { type: "string", description: "Non-winning Q# ID from the batch." },
                            observed: {
                                type: "string",
                                description: "Self-contained observed failure reason without transient Q# references.",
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
        description: "Archive an obsolete or no-longer-applicable problem out of default briefings, or pass archived=false to restore it. " +
            "Keep active fixed problems visible unless obsolete.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                id: { type: "string", description: "P# problem ID." },
                archived: { type: "boolean", description: "Defaults to true to archive; pass false to unarchive." },
            },
            required: ["cwd", "id"],
        },
    },
    {
        name: "consolidate",
        description: "Non-destructively generalize multiple problems or re-scope a drifted problem into a new active P#. " +
            "Merges attempts chronologically, unions tags and aliases, and archives sources with superseded_by pointing to the new ID.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                sources: {
                    type: "array",
                    items: { type: "string" },
                    description: 'Source P# IDs to supersede and archive, e.g. ["P1", "P3"] to merge or ["P1"] to re-scope.',
                },
                name: { type: "string", description: "Generalized or updated problem title for the new active entry." },
                tags: { type: "array", items: { type: "string" }, description: "Extra tags to union with source tags." },
            },
            required: ["cwd", "sources", "name"],
        },
    },
    {
        name: "init",
        description: "Create or update .sim/config.json without overwriting an existing ledger, sync the SIM pointer block into sync_targets, " +
            "warn on undocumented tools, and optionally install a staged pre-commit check.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                cwd: CWD_PROP,
                tools_dir: {
                    type: "string",
                    description: 'Optional directory for CLI scripts and standalone tool subprojects; defaults to "tools". Pass "" to disable tools_dir coverage checks while keeping .sim/skill-drafts/ promotion enabled.',
                },
                skills_dir: {
                    type: "string",
                    description: 'Skills directory for promoted tool and standalone skills; defaults to ".agents/skills".',
                },
                tool_gate_mode: { type: "string", enum: [...TOOL_GATE_MODES], description: 'Tool check mode; defaults to "enforce".' },
                tools_ignore: {
                    type: "array",
                    items: { type: "string" },
                    description: 'Entry globs in tools_dir to ignore, e.g. ["common_*", "docs-site"].',
                },
                summary_budget_chars: { type: "integer", description: "Char budget before summary switches to a 1-line index; defaults to 16000." },
                vcs_mode: {
                    type: "string",
                    enum: [...VCS_MODES],
                    description: 'Defaults to "tracked" to commit .sim/; "local" excludes it via .git/info/exclude.',
                },
                sync_targets: {
                    type: "array",
                    items: { type: "string" },
                    description: 'Relative instruction files to sync the SIM pointer block into; defaults to ["AGENTS.md"].',
                },
                queue_rule: {
                    type: "string",
                    description: `Custom text replacing SIM instruction 2 in synced files; pass "" to restore the default: "${DEFAULT_QUEUE_RULE}"`,
                },
                tool_rule: {
                    type: "string",
                    description: 'Custom text replacing SIM instruction 3 in synced files to match repo runtime tooling conventions; pass "" to restore the default.',
                },
                install_git_hook: {
                    type: "boolean",
                    description: "Insert the staged pre-commit tool check into .git/hooks/pre-commit. Preserves POSIX shell hooks and rejects non-shell hooks.",
                },
            },
            required: ["cwd"],
        },
    },
];
export const TOOL_BY_NAME = new Map(SIM_TOOL_DEFINITIONS.map((t) => [t.name, t]));
