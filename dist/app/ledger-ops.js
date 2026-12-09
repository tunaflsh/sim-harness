import { loadConfig, withProjectLock } from "../config.js";
import { commitLedgerIfTracked } from "../git/promote.js";
import { archiveProblem, consolidateProblems, unarchiveProblem } from "../ledger/ops.js";
import { loadLedger, saveLedger } from "../ledger/store.js";
export async function executeArchive(options) {
    return withProjectLock(options.simRoot, () => {
        const ledger = loadLedger(options.simRoot);
        const { problem, changed } = options.archived
            ? archiveProblem(ledger, options.id)
            : unarchiveProblem(ledger, options.id);
        const state = options.archived ? "archived" : "unarchived";
        let gitNote = null;
        if (changed) {
            saveLedger(options.simRoot, ledger);
            gitNote = commitLedgerIfTracked(options.simRoot, loadConfig(options.simRoot), `sim: ${options.archived ? "archive" : "unarchive"} ${problem.id}`);
        }
        return {
            problem,
            changed,
            state,
            gitNote,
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
        const gitNote = commitLedgerIfTracked(options.simRoot, loadConfig(options.simRoot), `sim: consolidate ${srcList} -> ${created.id}`);
        return {
            created,
            sources,
            summaryLine: `Consolidated ${srcList} -> ${created.id} (${created.attempts.length} attempts); archived ${srcList}`,
            gitNote,
        };
    });
}
