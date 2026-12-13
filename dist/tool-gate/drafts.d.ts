import { SKILL_DRAFTS_DIR, type SimConfig } from "../config.js";
import { ToolReport, type CheckToolsOptions } from "./types.js";
export { SKILL_DRAFTS_DIR };
export declare const SKILL_FILE = "SKILL.md";
export declare function dismissSkillDraft(root: string, rawStem: string): string;
export declare function checkTools(root: string, cfg?: SimConfig, options?: CheckToolsOptions): ToolReport;
export declare function formatToolReport(report: ToolReport): string;
