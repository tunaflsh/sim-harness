export * from "./config.js";
export * from "./ledger.js";
export * from "./sync.js";
export * from "./tool-gate.js";
export { runCli, type CliIO } from "./cli.js";
/**
 * Cordis / DSH plugin metadata and entry point (zero runtime dependencies).
 */
export declare const name = "sim-harness";
export declare function packageRoot(): string;
export declare function skillsRoot(): string;
interface CordisLikeContext {
    skills?: {
        addDir?: (dir: string) => unknown;
        addDirectory?: (dir: string) => unknown;
        register?: (entry: {
            name: string;
            path: string;
        }) => unknown;
    };
}
export declare function apply(ctx: CordisLikeContext | undefined): void;
