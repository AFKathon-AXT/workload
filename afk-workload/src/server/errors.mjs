export class AppError extends Error {
  constructor(code, message, status = 400, retryable = false) {
    super(message); this.code = code; this.status = status; this.retryable = retryable;
  }
}
export function invariant(condition, code, message, status = 400) {
  if (!condition) throw new AppError(code, message, status);
}
