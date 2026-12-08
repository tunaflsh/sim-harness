import { withProjectLock } from "../config/roots.js";
import { archiveProblem, consolidateProblems, unarchiveProblem } from "../ledger/ops.js";
import { loadLedger, saveLedger } from "../ledger/store.js";
import type { Problem } from "../ledger/types.js";

export interface ExecuteArchiveOptions {
  simRoot: string;
  id: string;
  archived: boolean;
}

export interface ArchiveResult {
  problem: Problem;
  changed: boolean;
  state: "archived" | "unarchived";
}

export async function executeArchive(options: ExecuteArchiveOptions): Promise<ArchiveResult> {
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

export interface ExecuteConsolidateOptions {
  simRoot: string;
  sources: string[];
  name: string;
  tags?: string[];
}

export interface ConsolidateResult {
  created: Problem;
  sources: string[];
  summaryLine: string;
}

export async function executeConsolidate(options: ExecuteConsolidateOptions): Promise<ConsolidateResult> {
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
