import { SimError } from "../core/errors.js";
export class PromoteConflictError extends SimError {
    pendingGitOp;
    constructor(message, pendingGitOp) {
        super(message);
        this.name = "PromoteConflictError";
        this.pendingGitOp = pendingGitOp;
    }
}
