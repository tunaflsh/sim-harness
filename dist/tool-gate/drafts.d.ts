import { type SimConfig } from "../config/constants.js";
import { ToolReport, type CheckToolsOptions, type PromotedSkill } from "./types.js";
export declare function normalizeDraftStem(raw: string): string;
export declare function dismissSkillDraft(root: string, rawStem: string): string;
export declare function listDraftFiles(root: string): Map<string, string>;
export declare function validateDraft(draftAbsPath: string, expectedName: string): {
    ok: boolean;
    problem: string;
};
export declare function promoteDraftFile(root: string, skillsDir: string, stem: string, draftRel: string): PromotedSkill;
export declare function promoteDraftFile(root: string, skillsDir: string, stem: string, draftRel: string, options: {
    skipInvalid: true;
}): PromotedSkill | null;
export declare function checkTools(root: string, cfg?: SimConfig, options?: CheckToolsOptions): ToolReport;
export declare function formatToolReport(report: ToolReport): string;
