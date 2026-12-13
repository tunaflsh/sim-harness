import { type SimConfig } from "../config.js";
import { ToolReport, type CheckToolsOptions } from "./types.js";
export declare const SKILL_FILE = "SKILL.md";
export declare const SKILL_DRAFTS_DIR = ".sim/skill-drafts";
export declare function dismissSkillDraft(root: string, rawStem: string): string;
export declare function checkTools(root: string, cfg?: SimConfig, options?: CheckToolsOptions): ToolReport;
export declare function formatToolReport(report: ToolReport): string;
