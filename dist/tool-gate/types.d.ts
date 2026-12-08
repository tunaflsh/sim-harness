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
export interface CheckToolsOptions {
    staged?: boolean;
    promote?: boolean;
    skill?: string;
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
    get failing(): ToolStatus[];
    failureMessage(): string;
    toDict(): ToolReportDict;
}
