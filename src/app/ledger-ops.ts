import { loadConfig, withProjectLock } from "../config.js";
import { commitLedgerIfTracked } from "../git/promote.js";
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
  gitNote: string | null;
}

export async function executeArchive(options: ExecuteArchiveOptions): Promise<ArchiveResult> {
  return withProjectLock(options.simRoot, () => {
    const ledger = loadLedger(options.simRoot);
    const { problem, changed } = options.archived
      ? archiveProblem(ledger, options.id)
      : unarchiveProblem(ledger, options.id);
    const state: "archived" | "unarchived" = options.archived ? "archived" : "unarchived";
    let gitNote: string | null = null;
    if (changed) {
      saveLedger(options.simRoot, ledger);
      gitNote = commitLedgerIfTracked(
        options.simRoot,
        loadConfig(options.simRoot),
        `sim: ${options.archived ? "archive" : "unarchive"} ${problem.id}`,
      );
    }
    return {
      problem,
      changed,
      state,
      gitNote,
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
  gitNote: string | null;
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
    const gitNote = commitLedgerIfTracked(
      options.simRoot,
      loadConfig(options.simRoot),
      `sim: consolidate ${srcList} -> ${created.id}`,
    );
    return {
      created,
      sources,
      summaryLine: `Consolidated ${srcList} -> ${created.id} (${created.attempts.length} attempts); archived ${srcList}`,
      gitNote,
    };
  });
}
