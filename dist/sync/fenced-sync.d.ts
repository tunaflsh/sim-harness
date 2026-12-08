import { type SimConfig } from "../config/constants.js";
export declare const START = "<!-- SIM:START -->";
export declare const END = "<!-- SIM:END -->";
export declare function renderBlock(body: string, newline?: string): string;
export declare function extractBlock(text: string): string | null;
export declare function applyFenced(text: string, body: string): string;
export declare function syncTarget(root: string, targetPath: string, body: string): "created" | "updated" | "unchanged";
export declare function syncAll(root: string, cfg?: SimConfig): Array<[string, string]>;
