import { loadConfig } from "../config.js";
import { idNum, loadLedger } from "../ledger/store.js";
import { readUsageEvents } from "./store.js";
function round2(n) {
    return Math.round(n * 100) / 100;
}
function round4(n) {
    return Math.round(n * 10_000) / 10_000;
}
function newerTs(current, candidate) {
    if (!current)
        return candidate;
    const curMs = Date.parse(current);
    const candMs = Date.parse(candidate);
    if (Number.isNaN(curMs))
        return candidate;
    if (Number.isNaN(candMs))
        return current;
    return candMs >= curMs ? candidate : current;
}
export function computeUsageStats(simRoot, options = {}) {
    const cfg = loadConfig(simRoot);
    const ledger = loadLedger(simRoot);
    const { events, malformedLines } = readUsageEvents(simRoot, {
        days: options.days,
        nowMs: options.nowMs,
    });
    const byChannel = {
        mcp: 0,
        dsh: 0,
        cli: 0,
    };
    const toolAcc = new Map();
    let errors = 0;
    let totalDurationMs = 0;
    let linkedWorktreeCalls = 0;
    // Summary health
    let summaryPulls = 0;
    let summaryExpanded = 0;
    let summaryOverflow = 0;
    let summaryEmpty = 0;
    let summaryCharsSum = 0;
    let summaryCharsCount = 0;
    let summaryCharsMax = 0;
    // Search health
    let searches = 0;
    let zeroMatchCount = 0;
    const zeroMatchQueries = new Map();
    const probAcc = new Map();
    for (const p of ledger.problems) {
        probAcc.set(p.id.toUpperCase(), {
            summary_impressions: 0,
            id_lookups: 0,
            search_hits: 0,
            updates: 0,
            last_seen: null,
        });
    }
    for (const ev of events) {
        byChannel[ev.channel] += 1;
        if (!ev.ok)
            errors += 1;
        totalDurationMs += ev.duration_ms;
        if (ev.linked_worktree)
            linkedWorktreeCalls += 1;
        const tb = toolAcc.get(ev.tool) ?? { calls: 0, errors: 0, totalDurationMs: 0 };
        tb.calls += 1;
        if (!ev.ok)
            tb.errors += 1;
        tb.totalDurationMs += ev.duration_ms;
        toolAcc.set(ev.tool, tb);
        if (!ev.ok) {
            continue;
        }
        if (ev.tool === "summary") {
            summaryPulls += 1;
            if (ev.mode === "expanded")
                summaryExpanded += 1;
            else if (ev.mode === "index")
                summaryOverflow += 1;
            else if (ev.mode === "empty")
                summaryEmpty += 1;
            if (typeof ev.chars === "number") {
                summaryCharsSum += ev.chars;
                summaryCharsCount += 1;
                if (ev.chars > summaryCharsMax)
                    summaryCharsMax = ev.chars;
            }
            if (ev.shown_ids) {
                for (const id of ev.shown_ids) {
                    const acc = probAcc.get(id.toUpperCase());
                    if (acc)
                        acc.summary_impressions += 1;
                }
            }
        }
        else if (ev.tool === "find") {
            if (ev.find_mode === "id" && ev.lookup_ids) {
                for (const id of ev.lookup_ids) {
                    const acc = probAcc.get(id.toUpperCase());
                    if (acc) {
                        acc.id_lookups += 1;
                        acc.last_seen = newerTs(acc.last_seen, ev.ts);
                    }
                }
            }
            else if (ev.find_mode === "search") {
                searches += 1;
                const matches = ev.match_count ?? ev.matched_ids?.length ?? 0;
                if (matches === 0) {
                    zeroMatchCount += 1;
                    const q = ev.query?.trim().toLowerCase();
                    if (q) {
                        zeroMatchQueries.set(q, (zeroMatchQueries.get(q) ?? 0) + 1);
                    }
                }
                if (ev.matched_ids) {
                    for (const id of ev.matched_ids) {
                        const acc = probAcc.get(id.toUpperCase());
                        if (acc) {
                            acc.search_hits += 1;
                            acc.last_seen = newerTs(acc.last_seen, ev.ts);
                        }
                    }
                }
            }
        }
        else if (ev.tool === "record" ||
            ev.tool === "queue" ||
            ev.tool === "promote" ||
            ev.tool === "archive" ||
            ev.tool === "consolidate" ||
            ev.tool === "select") {
            if (ev.problem_ids) {
                for (const id of ev.problem_ids) {
                    const acc = probAcc.get(id.toUpperCase());
                    if (acc) {
                        acc.updates += 1;
                        acc.last_seen = newerTs(acc.last_seen, ev.ts);
                    }
                }
            }
        }
    }
    const totalCalls = events.length;
    const byTool = {};
    const sortedTools = [...toolAcc.entries()].sort((a, b) => {
        if (b[1].calls !== a[1].calls)
            return b[1].calls - a[1].calls;
        return a[0].localeCompare(b[0]);
    });
    for (const [tool, bucket] of sortedTools) {
        byTool[tool] = {
            calls: bucket.calls,
            errors: bucket.errors,
            avg_duration_ms: bucket.calls > 0 ? round2(bucket.totalDurationMs / bucket.calls) : 0,
        };
    }
    const avgSummaryChars = summaryCharsCount > 0 ? Math.round(summaryCharsSum / summaryCharsCount) : 0;
    const topZeroMatchQueries = [...zeroMatchQueries.entries()]
        .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
        .slice(0, 10)
        .map(([query, count]) => ({ query, count }));
    let activeCount = 0;
    let archivedCount = 0;
    const includeArchived = Boolean(options.includeArchived);
    const problems = [];
    const neverAccessed = [];
    for (const p of ledger.problems) {
        if (p.archived)
            archivedCount += 1;
        else
            activeCount += 1;
        const acc = probAcc.get(p.id.toUpperCase());
        const isNeverAccessed = acc.id_lookups === 0 && acc.search_hits === 0 && acc.updates === 0;
        const isStale = !p.archived && isNeverAccessed;
        if (isStale) {
            neverAccessed.push(p.id);
        }
        if (!p.archived || includeArchived) {
            problems.push({
                id: p.id,
                name: p.name,
                archived: p.archived,
                tags: [...p.tags],
                attempts: p.attempts.length,
                summary_impressions: acc.summary_impressions,
                id_lookups: acc.id_lookups,
                search_hits: acc.search_hits,
                updates: acc.updates,
                last_seen: acc.last_seen,
                never_accessed: isNeverAccessed,
                stale: isStale,
            });
        }
    }
    problems.sort((a, b) => {
        if (a.archived !== b.archived)
            return a.archived ? 1 : -1;
        const actA = a.id_lookups + a.search_hits + a.updates;
        const actB = b.id_lookups + b.search_hits + b.updates;
        if (actB !== actA)
            return actB - actA;
        if (b.summary_impressions !== a.summary_impressions)
            return b.summary_impressions - a.summary_impressions;
        return idNum(a.id) - idNum(b.id);
    });
    neverAccessed.sort((a, b) => idNum(a) - idNum(b));
    return {
        window_days: options.days ?? null,
        total_calls: totalCalls,
        errors,
        error_rate: totalCalls > 0 ? round4(errors / totalCalls) : 0,
        avg_duration_ms: totalCalls > 0 ? round2(totalDurationMs / totalCalls) : 0,
        linked_worktree_calls: linkedWorktreeCalls,
        malformed_lines: malformedLines,
        by_channel: byChannel,
        by_tool: byTool,
        summary_health: {
            pulls: summaryPulls,
            expanded_count: summaryExpanded,
            index_overflow_count: summaryOverflow,
            empty_count: summaryEmpty,
            overflow_rate: summaryPulls > 0 ? round4(summaryOverflow / summaryPulls) : 0,
            avg_chars: avgSummaryChars,
            max_chars: summaryCharsMax,
            budget_chars: cfg.summary_budget_chars,
            budget_utilization: cfg.summary_budget_chars > 0 ? round4(avgSummaryChars / cfg.summary_budget_chars) : 0,
        },
        search_health: {
            searches,
            zero_match_count: zeroMatchCount,
            zero_match_rate: searches > 0 ? round4(zeroMatchCount / searches) : 0,
            top_zero_match_queries: topZeroMatchQueries,
        },
        active_problems_count: activeCount,
        archived_problems_count: archivedCount,
        problems,
        never_accessed: neverAccessed,
        stale_problems: [...neverAccessed],
    };
}
function formatPct(rate) {
    return `${(rate * 100).toFixed(1)}%`;
}
export function renderUsageStats(report) {
    const windowLabel = report.window_days !== null
        ? `last ${report.window_days} ${report.window_days === 1 ? "day" : "days"}`
        : "all time";
    const lines = [
        `## SIM Usage & Relevance Stats (${windowLabel} | ${report.total_calls} calls)`,
        `- Calls: ${report.total_calls} total, ${report.errors} errors (${formatPct(report.error_rate)}), avg ${report.avg_duration_ms} ms`,
        `- Channels: mcp=${report.by_channel.mcp}, dsh=${report.by_channel.dsh}, cli=${report.by_channel.cli}` +
            (report.linked_worktree_calls > 0 ? ` | linked worktrees: ${report.linked_worktree_calls}` : ""),
    ];
    const toolEntries = Object.entries(report.by_tool);
    if (toolEntries.length > 0) {
        const parts = toolEntries.map(([name, b]) => b.errors > 0 ? `${name}=${b.calls} (${b.errors} err)` : `${name}=${b.calls}`);
        lines.push(`- Tools: ${parts.join(", ")}`);
    }
    else {
        lines.push("- Tools: none");
    }
    const sh = report.summary_health;
    lines.push(`- Summary health: ${sh.pulls} pulls (${sh.expanded_count} expanded, ${sh.index_overflow_count} index overflow [${formatPct(sh.overflow_rate)}], ${sh.empty_count} empty), avg ${sh.avg_chars} / ${sh.budget_chars} chars (${formatPct(sh.budget_utilization)})`);
    const fh = report.search_health;
    let searchLine = `- Search health: ${fh.searches} searches, ${fh.zero_match_count} zero-match (${formatPct(fh.zero_match_rate)})`;
    if (fh.top_zero_match_queries.length > 0) {
        const top = fh.top_zero_match_queries
            .slice(0, 5)
            .map((q) => `"${q.query}" (${q.count})`)
            .join(", ");
        searchLine += `; top zero-match: ${top}`;
    }
    lines.push(searchLine);
    if (report.malformed_lines > 0) {
        lines.push(`- Note: skipped ${report.malformed_lines} malformed line(s) in .sim/usage.jsonl`);
    }
    const scopeSuffix = report.archived_problems_count > 0
        ? `${report.active_problems_count} active, ${report.archived_problems_count} archived`
        : `${report.active_problems_count} active`;
    lines.push("", `### Problem Relevance (${scopeSuffix})`);
    if (report.problems.length === 0) {
        if (report.archived_problems_count > 0) {
            lines.push(`- No active problems in ledger (${report.archived_problems_count} archived; pass --include-archived to show).`);
        }
        else {
            lines.push("- No problems in ledger.");
        }
    }
    else {
        for (const p of report.problems) {
            const badges = [];
            if (p.archived)
                badges.push("archived");
            if (p.stale)
                badges.push("never accessed");
            const badgeStr = badges.length > 0 ? ` [${badges.join(", ")}]` : "";
            const seenStr = p.last_seen ? ` | last accessed: ${p.last_seen}` : "";
            lines.push(`- ${p.id}${badgeStr}: ${p.id_lookups} lookups, ${p.search_hits} search hits, ${p.updates} updates, ${p.summary_impressions} summary impressions${seenStr} — ${p.name}`);
        }
    }
    if (report.stale_problems.length > 0) {
        const byId = new Map(report.problems.map((p) => [p.id, p]));
        lines.push("", `### Never-Accessed Active Problems (${report.stale_problems.length})`);
        for (const id of report.stale_problems) {
            const p = byId.get(id);
            if (p) {
                lines.push(`- ${p.id}: ${p.name} (${p.summary_impressions} summary impressions, 0 lookups/searches/updates)`);
            }
            else {
                lines.push(`- ${id}`);
            }
        }
    }
    return lines.join("\n") + "\n";
}
