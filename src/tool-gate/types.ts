export interface DraftStatus {
  path: string; // relative to project root, posix separators
  ok: boolean;
  problem: string;
}

export interface StandaloneDraftStatus {
  name: string;
  path: string; // relative to project root, posix separators
  skill_path: string; // relative to project root, posix separators
  ok: boolean;
  problem: string;
}

export interface PromotedSkill {
  name: string;
  from: string; // relative to project root, posix separators
  to: string; // relative to project root, posix separators
}

export interface ToolStatus {
  name: string;
  path: string; // relative to project root, posix separators
  skill_path: string; // relative to project root, posix separators
  ok: boolean;
  problem: string; // "" | "missing SKILL.md" | "invalid SKILL.md: ..."
  description: string;
  draft?: DraftStatus;
}

export interface SkillStatus {
  name: string;
  skill_path: string; // relative to project root, posix separators
  ok: boolean;
  problem: string; // "" | "missing SKILL.md" | "invalid SKILL.md: ..."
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

export class ToolReport {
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
  }) {
    this.enabled = opts.enabled;
    this.staged = Boolean(opts.staged);
    this.tools_dir = opts.tools_dir;
    this.skills_dir = opts.skills_dir;
    this.tools = opts.tools ? [...opts.tools] : [];
    this.skills = opts.skills ? [...opts.skills] : [];
    this.promoted = opts.promoted ? [...opts.promoted] : [];
    this.standalone_drafts = opts.standalone_drafts ? [...opts.standalone_drafts] : [];
  }

  get ok(): boolean {
    return this.tools.every((t) => t.ok) && this.skills.every((s) => s.ok);
  }

  get failing(): ToolStatus[] {
    return this.tools.filter((t) => !t.ok);
  }

  get failingSkills(): SkillStatus[] {
    return this.skills.filter((s) => !s.ok);
  }

  failureMessage(): string {
    const parts: string[] = [];
    const badTools = this.failing;
    if (badTools.length > 0) {
      const names = badTools
        .map((t) => (t.problem === "missing SKILL.md" ? t.name : `${t.name} (${t.problem})`))
        .join(", ");
      parts.push(`Undocumented tool(s) in ${this.tools_dir}/: ${names}.`);
    }
    const badSkills = this.failingSkills;
    if (badSkills.length > 0) {
      const names = badSkills
        .map((s) => (s.problem === "missing SKILL.md" ? s.name : `${s.name} (${s.problem})`))
        .join(", ");
      parts.push(`Invalid skill(s) in ${this.skills_dir}/: ${names}.`);
    }
    return parts.join(" ");
  }

  toDict(): ToolReportDict {
    return {
      ok: this.ok,
      enabled: this.enabled,
      staged: this.staged,
      tools_dir: this.tools_dir,
      skills_dir: this.skills_dir,
      tools: this.tools.map((t) => ({
        ...t,
        ...(t.draft ? { draft: { ...t.draft } } : {}),
      })),
      skills: this.skills.map((s) => ({ ...s })),
      promoted: this.promoted.map((p) => ({ ...p })),
      standalone_drafts: this.standalone_drafts.map((d) => ({ ...d })),
    };
  }
}
