import type { SimConfig } from "../config.js";
export interface InteractiveIO {
    stdout: (text: string) => void;
    ask?: (prompt: string) => Promise<string>;
}
export declare function promptInteractiveInit(io: InteractiveIO, cfg: SimConfig): Promise<SimConfig>;
