export class SimError extends Error {
    constructor(message) {
        super(message);
        this.name = "SimError";
    }
}
export class SyncError extends SimError {
    results;
    constructor(message, results) {
        super(message);
        this.name = "SyncError";
        if (results) {
            this.results = results;
        }
    }
}
export class UsageError extends SimError {
    constructor(message) {
        super(message);
        this.name = "UsageError";
    }
}
