export interface DraftStatus {
    path: string;
    ok: boolean;
    problem: string;
}
export interface StandaloneDraftStatus {
    name: string;
    path: string;
    skill_path: string;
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
export interface SkillStatus {
    name: string;
    skill_path: string;
    ok: boolean;
    problem: string;
    description: string;
}
export interface ToolReportDict {
    ok: boolean;
    enabled: boolean;
    staged: boolean;
    tools_dir: string;
    skills_dir: string;
    tools: ToolStatus[];
    skills: SkillStatus[];
    promoted: PromotedSkill[];
    standalone_drafts: StandaloneDraftStatus[];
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
    readonly skills: SkillStatus[];
    readonly promoted: PromotedSkill[];
    readonly standalone_drafts: StandaloneDraftStatus[];
    constructor(opts: {
        enabled: boolean;
        tools_dir: string;
        skills_dir: string;
        staged?: boolean;
        tools?: ToolStatus[];
        skills?: SkillStatus[];
        promoted?: PromotedSkill[];
        standalone_drafts?: StandaloneDraftStatus[];
    });
    get ok(): boolean;
    get failing(): ToolStatus[];
    get failingSkills(): SkillStatus[];
    failureMessage(): string;
    toDict(): ToolReportDict;
}
