import * as readline from "node:readline/promises";

import type { SimConfig } from "../config/constants.js";
import { SimError } from "../core/errors.js";
import { parseTargets } from "./argv.js";

export interface InteractiveIO {
  stdout: (text: string) => void;
  ask?: (prompt: string) => Promise<string>;
}

export async function promptLine(
  askRaw: (prompt: string) => Promise<string>,
  prompt: string,
  def: string,
): Promise<string> {
  let ans: string;
  try {
    ans = (await askRaw(`${prompt} [${def}]: `)).trim();
  } catch (err) {
    if (err instanceof SimError) throw err;
    throw new SimError("interactive init aborted (end of input)");
  }
  return ans || def;
}

export async function promptInteractiveInit(io: InteractiveIO, cfg: SimConfig): Promise<SimConfig> {
  let rl: readline.Interface | null = null;
  const askRaw = async (prompt: string): Promise<string> => {
    if (io.ask) {
      return io.ask(prompt);
    }
    if (!rl) {
      rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    }
    try {
      return await rl.question(prompt);
    } catch {
      throw new SimError("interactive init aborted (end of input)");
    }
  };

  try {
    io.stdout("sim-harness init — 3 quick setup prompts (Enter keeps the [default]).\n\n");

    const toolsDir = await promptLine(
      askRaw,
      "1a. Tools directory ('none' disables the tool gate)",
      cfg.tools_dir || "none",
    );
    cfg.tools_dir = toolsDir.toLowerCase() === "none" ? "" : toolsDir;
    cfg.skills_dir = await promptLine(askRaw, "1b. Skills directory", cfg.skills_dir);
    cfg.tool_gate_mode = (await promptLine(
      askRaw,
      "1c. Tool gate mode (enforce/warn/off)",
      cfg.tool_gate_mode,
    )) as SimConfig["tool_gate_mode"];

    const budgetStr = await promptLine(askRaw, "2. Summary budget (chars)", String(cfg.summary_budget_chars));
    if (!/^-?\d+$/.test(budgetStr)) {
      throw new SimError(`summary budget must be an integer, got ${JSON.stringify(budgetStr)}`);
    }
    cfg.summary_budget_chars = Number.parseInt(budgetStr, 10);

    cfg.vcs_mode = (await promptLine(
      askRaw,
      "3a. VCS mode (tracked = commit .sim/, local = .git/info/exclude)",
      cfg.vcs_mode,
    )) as SimConfig["vcs_mode"];

    const defaultTargets = cfg.sync_targets.join(",") || "none";
    const targetsStr = await promptLine(
      askRaw,
      "3b. Sync targets (comma-separated relative file paths, or 'none')",
      defaultTargets,
    );
    cfg.sync_targets = targetsStr.toLowerCase() === "none" ? [] : parseTargets([targetsStr]);

    return cfg;
  } finally {
    (rl as readline.Interface | null)?.close();
  }
}
