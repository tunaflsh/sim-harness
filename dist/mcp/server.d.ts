export interface JsonRpcResponse {
    jsonrpc: "2.0";
    id: string | number | null;
    result?: unknown;
    error?: {
        code: number;
        message: string;
    };
}
export declare function handleJsonRpcMessage(msg: unknown): Promise<JsonRpcResponse | null>;
export declare function startStdioServer(input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream): void;
