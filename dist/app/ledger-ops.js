import { withProjectLock } from "../config/roots.js";
import { archiveProblem, consolidateProblems, unarchiveProblem } from "../ledger/ops.js";
import { loadLedger, saveLedger } from "../ledger/store.js";
export async function executeArchive(options) {
    return withProjectLock(options.simRoot, () => {
        const ledger = loadLedger(options.simRoot);
        const { problem, changed } = options.archived
            ? archiveProblem(ledger, options.id)
            : unarchiveProblem(ledger, options.id);
        if (changed) {
            saveLedger(options.simRoot, ledger);
        }
        return {
            problem,
            changed,
            state: options.archived ? "archived" : "unarchived",
        };
    });
}
export async function executeConsolidate(options) {
    return withProjectLock(options.simRoot, () => {
        const ledger = loadLedger(options.simRoot);
        const created = consolidateProblems(ledger, {
            sources: options.sources,
            name: options.name,
            tags: options.tags ?? [],
        });
        saveLedger(options.simRoot, ledger);
        const sources = created.supersedes ?? [];
        const srcList = sources.join(", ");
        return {
            created,
            sources,
            summaryLine: `Consolidated ${srcList} -> ${created.id} (${created.attempts.length} attempts); archived ${srcList}`,
        };
    });
}
