import { type SimConfig } from "./config.js";
export declare const SCRIPT_EXTENSIONS: Set<string>;
export declare const IGNORED_NAMES: Set<string>;
export declare const IGNORED_SUFFIXES: string[];
export declare const SKILL_FILE = "SKILL.md";
export declare const SKILL_DRAFTS_DIR = ".sim/skill-drafts";
export interface DraftStatus {
    path: string;
    ok: boolean;
    problem: string;
}
export interface PromotedSkill {
    name: string;
    from: string;
    to: string;
}
export interface ToolStatus {
    name: string;
    path: string;
    skill_path: string;
    ok: boolean;
    problem: string;
    description: string;
    draft?: DraftStatus;
}
export interface ToolReportDict {
    ok: boolean;
    enabled: boolean;
    staged: boolean;
    tools_dir: string;
    skills_dir: string;
    tools: ToolStatus[];
    promoted: PromotedSkill[];
    orphan_drafts: string[];
}
export declare class ToolReport {
    readonly enabled: boolean;
    readonly staged: boolean;
    readonly tools_dir: string;
    readonly skills_dir: string;
    readonly tools: ToolStatus[];
    readonly promoted: PromotedSkill[];
    readonly orphan_drafts: string[];
    constructor(opts: {
        enabled: boolean;
        tools_dir: string;
        skills_dir: string;
        staged?: boolean;
        tools?: ToolStatus[];
        promoted?: PromotedSkill[];
        orphan_drafts?: string[];
    });
    get ok(): boolean;
    get registered(): ToolStatus[];
    get failing(): ToolStatus[];
    failureMessage(): string;
    toDict(): ToolReportDict;
}
/**
 * Parse the leading `---` YAML frontmatter block (flat `key: value` subset).
 * Supports plain/quoted scalars (including multi-line plain scalars and trailing
 * comments) and `|` / `>` block scalars. Returns `null` if missing or unterminated.
 */
export declare function parseFrontmatter(input: string): Record<string, string> | null;
export declare function validateSkill(skillPath: string, expectedName: string): {
    ok: boolean;
    problem: string;
    description: string;
};
export declare function toolName(entry: string): string;
export declare function getStagedToolEntries(root: string, toolsDir: string): Set<string>;
export declare function discoverTools(root: string, cfg: SimConfig, onlyEntries?: Set<string>): Array<{
    name: string;
    relPath: string;
}>;
export interface CheckToolsOptions {
    staged?: boolean;
    promote?: boolean;
    skill?: string;
}
export declare function dismissSkillDraft(root: string, rawStem: string): string;
export declare function checkTools(root: string, cfg?: SimConfig, options?: CheckToolsOptions): ToolReport;
export declare function formatToolReport(report: ToolReport): string;
