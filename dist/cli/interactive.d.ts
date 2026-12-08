import type { SimConfig } from "../config/constants.js";
export interface InteractiveIO {
    stdout: (text: string) => void;
    ask?: (prompt: string) => Promise<string>;
}
export declare function promptLine(askRaw: (prompt: string) => Promise<string>, prompt: string, def: string): Promise<string>;
export declare function promptInteractiveInit(io: InteractiveIO, cfg: SimConfig): Promise<SimConfig>;
