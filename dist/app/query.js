import { loadConfig } from "../config/schema.js";
import { SimError } from "../core/errors.js";
import { find } from "../ledger/ops.js";
import { renderFind, renderShow, renderSummary } from "../ledger/render.js";
import { getProblem, loadLedger } from "../ledger/store.js";
import { renderQueueShow, renderQueueSummary } from "../queue/ops.js";
import { getQueueItem, isQueueId, loadQueue } from "../queue/store.js";
import { checkTools, formatToolReport } from "../tool-gate/drafts.js";
export function executeSummary(options) {
    const cfg = loadConfig(options.simRoot);
    const ledger = loadLedger(options.simRoot);
    const pendingLines = options.includeQueue ? renderQueueSummary(loadQueue(options.simRoot)) : [];
    const text = renderSummary(ledger, cfg, {
        tags: options.tags ?? [],
        budget: options.budget,
        pendingLines,
    });
    return { text };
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
        const textBlocks = [];
        for (const tok of tokens) {
            if (isQueueId(tok)) {
                const item = getQueueItem(queue, tok);
                if (seen.has(item.id))
                    continue;
                seen.add(item.id);
                jsonItems.push(item);
                textBlocks.push(renderQueueShow(item));
            }
            else {
                const problem = getProblem(ledger, tok);
                if (seen.has(problem.id))
                    continue;
                seen.add(problem.id);
                jsonItems.push(problem);
                textBlocks.push(renderShow(ledger, problem));
            }
        }
        return {
            mode: "id",
            text: textBlocks.join("\n"),
            json: tokens.length === 1 ? jsonItems[0] : jsonItems,
            matchCount: jsonItems.length,
        };
    }
    const results = find(ledger, options.query ?? "", {
        tags: options.tags ?? [],
        verdicts: options.verdicts ?? [],
        includeArchived: Boolean(options.includeArchived),
    });
    return {
        mode: "search",
        text: renderFind(results),
        json: results.map((r) => ({ problem: r.problem, matched_attempts: r.attempts.map((a) => a.attempt) })),
        matchCount: results.length,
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
