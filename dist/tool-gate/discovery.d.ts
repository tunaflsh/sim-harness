import { type SimConfig } from "../config/constants.js";
export declare function toolName(entry: string): string;
export declare function getStagedToolEntries(root: string, toolsDir: string): Set<string>;
export declare function discoverTools(root: string, cfg: SimConfig, onlyEntries?: Set<string>): Array<{
    name: string;
    relPath: string;
}>;
