export class SimError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SimError";
  }
}

export class SyncError extends SimError {
  results?: Array<[string, string]>;

  constructor(message: string, results?: Array<[string, string]>) {
    super(message);
    this.name = "SyncError";
    if (results) {
      this.results = results;
    }
  }
}

export class UsageError extends SimError {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}
