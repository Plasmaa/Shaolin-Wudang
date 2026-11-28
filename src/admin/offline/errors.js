/** Error thrown by local handlers; mirrors the server's `{ error, details }` responses. */
export class ApiError extends Error {
  constructor(status, code, details) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Thrown by api.js when a network-only route is called while offline. */
export const offlineError = () => new ApiError(503, 'offline');
