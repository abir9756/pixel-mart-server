// Request validation middleware backed by Zod schemas.
import { AppError } from "../utils/AppError.js"

export function validate(schema, source = "body") {
  return (req, res, next) => {
    const result = schema.safeParse(req[source] ?? {})
    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        field: issue.path.join(".") || source,
        message: issue.message,
      }))
      return next(
        new AppError(422, details[0]?.message || "Validation failed.", "VALIDATION_ERROR", details)
      )
    }
    req[source === "body" ? "body" : source === "query" ? "validatedQuery" : "validatedParams"] =
      result.data
    next()
  }
}
