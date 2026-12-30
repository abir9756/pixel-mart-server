// Application error type used across services, controllers and middleware.
export class AppError extends Error {
  constructor(status, message, code = undefined, details = undefined) {
    super(message)
    this.name = "AppError"
    this.status = status
    this.code = code
    this.details = details
    this.isOperational = true
  }
}

// Wrap async route handlers so rejected promises reach the error middleware.
export const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next)
}
