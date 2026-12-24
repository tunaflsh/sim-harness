import * as path from "node:path";
import { loadConfig } from "../config.js";
import { SimError } from "../core/errors.js";
import { readCommitMetadata } from "../core/git.js";
import { find } from "../ledger/ops.js";
import { renderFind, renderSharedSummaryHeader, renderShow, renderSummaryDetailed } from "../ledger/render.js";
import { getProblem, loadLedger } from "../ledger/store.js";
import { getQueueItem, isQueueId, loadQueue, renderQueueShow, renderQueueSummary } from "../queue.js";
import { checkTools, formatToolReport } from "../tool-gate/drafts.js";
import { buildUsageEvent, recordUsageEvent } from "../usage/store.js";
export function executeSummary(options) {
    const cfg = loadConfig(options.simRoot);
    const ledger = loadLedger(options.simRoot);
    const pendingLines = options.includeQueue ? renderQueueSummary(loadQueue(options.simRoot)) : [];
    return renderSummaryDetailed(ledger, cfg, {
        budget: options.budget,
        pendingLines,
    });
}
export function executeMultiSummary(options) {
    const uniqueRoots = [];
    const seen = new Set();
    for (const r of options.simRoots) {
        if (!seen.has(r)) {
            seen.add(r);
            uniqueRoots.push(r);
        }
    }
    if (uniqueRoots.length === 0) {
        throw new SimError("at least one SIM workspace root is required");
    }
    if (uniqueRoots.length === 1) {
        const single = executeSummary({
            simRoot: uniqueRoots[0],
            budget: options.budget,
            includeQueue: options.includeQueue,
        });
        return {
            text: single.text,
            workspaces: [{ simRoot: uniqueRoots[0], ...single }],
        };
    }
    const sections = [renderSharedSummaryHeader().trimEnd()];
    const workspaces = [];
    for (const simRoot of uniqueRoots) {
        const cfg = loadConfig(simRoot);
        const ledger = loadLedger(simRoot);
        const pendingLines = options.includeQueue ? renderQueueSummary(loadQueue(simRoot)) : [];
        const label = `${path.basename(simRoot) || simRoot} (\`${simRoot}\`)`;
        const res = renderSummaryDetailed(ledger, cfg, {
            budget: options.budget,
            pendingLines,
            includeSharedRules: false,
            workspaceHeading: label,
        });
        workspaces.push({ simRoot, ...res });
        sections.push(res.text.trimEnd());
    }
    return {
        text: sections.join("\n\n") + "\n",
        workspaces,
    };
}
export function recordExtraSummaryUsage(allRoots, workspaces, channel, includeQueue, durationMs) {
    for (let i = 1; i < workspaces.length; i += 1) {
        const ws = workspaces[i];
        const extraRoot = allRoots[i];
        recordUsageEvent(extraRoot.simRoot, buildUsageEvent({
            tool: "summary",
            channel,
            ok: true,
            durationMs,
            linkedWorktree: extraRoot.worktreeRoot !== extraRoot.simRoot,
            meta: {
                include_queue: includeQueue,
                mode: ws.mode,
                chars: ws.chars,
                budget: ws.budget,
                shown_ids: ws.shownIds,
            },
        }));
    }
}
export function executeFind(options) {
    const ledger = loadLedger(options.simRoot);
    if (options.ids !== undefined) {
        const tokens = [];
        for (const raw of options.ids) {
            for (const part of raw.split(",")) {
                const trimmed = part.trim();
                if (trimmed) {
                    tokens.push(trimmed);
                }
            }
        }
        if (tokens.length === 0) {
            throw new SimError("'id' must contain at least one problem or queue ID");
        }
        const queue = loadQueue(options.simRoot);
        const seen = new Set();
        const jsonItems = [];
        const resolvedEntries = [];
        const commitShas = [];
        for (const tok of tokens) {
            if (isQueueId(tok)) {
                const item = getQueueItem(queue, tok);
                if (seen.has(item.id))
                    continue;
                seen.add(item.id);
                jsonItems.push(item);
                resolvedEntries.push({ kind: "queue", item });
            }
            else {
                const problem = getProblem(ledger, tok);
                if (seen.has(problem.id))
                    continue;
                seen.add(problem.id);
                jsonItems.push(problem);
                resolvedEntries.push({ kind: "problem", problem });
                for (const a of problem.attempts) {
                    if (a.commits) {
                        commitShas.push(...a.commits);
                    }
                }
            }
        }
        const commitMetadata = commitShas.length > 0 ? readCommitMetadata(options.simRoot, commitShas) : undefined;
        const textBlocks = resolvedEntries.map((entry) => entry.kind === "queue"
            ? renderQueueShow(entry.item)
            : renderShow(ledger, entry.problem, { commitMetadata }));
        return {
            mode: "id",
            text: textBlocks.join("\n"),
            json: tokens.length === 1 ? jsonItems[0] : jsonItems,
            matchCount: jsonItems.length,
            lookupIds: resolvedEntries.map((entry) => (entry.kind === "queue" ? entry.item.id : entry.problem.id)),
        };
    }
    const results = find(ledger, options.query ?? "", {
        verdicts: options.verdicts ?? [],
        includeArchived: Boolean(options.includeArchived),
    });
    return {
        mode: "search",
        text: renderFind(results),
        json: results.map((r) => ({ problem: r.problem, matched_attempts: r.attempts.map((a) => a.attempt) })),
        matchCount: results.length,
        matchedIds: results.map((r) => r.problem.id),
    };
}
export function executeCheckTools(options) {
    const cfg = loadConfig(options.simRoot);
    const report = checkTools(options.worktreeRoot, cfg, { staged: Boolean(options.staged) });
    const failed = !report.ok && (Boolean(options.strict) || cfg.tool_gate_mode === "enforce");
    return {
        config: cfg,
        report,
        failed,
        text: formatToolReport(report),
        json: report.toDict(),
    };
}
