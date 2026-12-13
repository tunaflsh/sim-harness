import { SimError } from "../core/errors.js";
export const ON_PUSHED_MODES = ["revert", "rewrite"];
export class PromoteConflictError extends SimError {
    pendingGitOp;
    constructor(message, pendingGitOp) {
        super(message);
        this.name = "PromoteConflictError";
        this.pendingGitOp = pendingGitOp;
    }
}
export class OnPushedGuardError extends SimError {
    constructor(message) {
        super(message);
        this.name = "OnPushedGuardError";
    }
}
