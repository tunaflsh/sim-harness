import { type SimConfig } from "../config.js";
export declare const SCRIPT_EXTENSIONS: Set<string>;
export declare const PROJECT_MANIFESTS: ReadonlySet<string>;
export declare const IGNORED_NAMES: Set<string>;
export declare const IGNORED_SUFFIXES: string[];
export declare function toolName(entry: string): string;
export declare function getStagedToolEntries(root: string, toolsDir: string): Set<string>;
export declare function getStagedSkillStems(root: string, skillsDir: string): Set<string>;
export declare function discoverSkills(root: string, skillsDir: string, onlyStems?: Set<string>): Array<{
    name: string;
    skillPath: string;
}>;
export declare function discoverTools(root: string, cfg: SimConfig, onlyEntries?: Set<string>): Array<{
    name: string;
    relPath: string;
}>;
