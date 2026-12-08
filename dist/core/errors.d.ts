export declare class SimError extends Error {
    constructor(message: string);
}
export declare class SyncError extends SimError {
    results?: Array<[string, string]>;
    constructor(message: string, results?: Array<[string, string]>);
}
export declare class UsageError extends SimError {
    constructor(message: string);
}
