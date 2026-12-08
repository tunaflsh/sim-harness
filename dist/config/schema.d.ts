import { type SimConfig } from "./constants.js";
export declare function validateConfig(cfg: unknown): SimConfig;
export declare function loadConfig(root: string): SimConfig;
export declare function writeConfig(root: string, cfg: unknown): SimConfig;
