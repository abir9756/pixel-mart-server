// Centralised Express error handling.
import multer from "multer"
import { env } from "../config/env.js"
import { AppError } from "../utils/AppError.js"

export function notFound(req, res) {
  res.status(404).json({ success: false, message: `Route not found: ${req.method} ${req.originalUrl}`, code: "NOT_FOUND" })
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(error, req, res, next) {
  // Multer upload errors
  if (error instanceof multer.MulterError) {
    const message =
      error.code === "LIMIT_FILE_SIZE"
        ? "The uploaded file is too large."
        : `Upload failed: ${error.message}`
    return res.status(400).json({ success: false, message, code: "UPLOAD_ERROR" })
  }

  // Duplicate key (unique index) violations
  if (error?.code === 11000) {
    const field = Object.keys(error.keyPattern || error.keyValue || {})[0] || "value"
    return res.status(409).json({
      success: false,
      message: `A record with this ${field} already exists.`,
      code: "DUPLICATE",
    })
  }

  // Invalid ObjectId cast
  if (error?.name === "BSONError" || error?.name === "BSONTypeError") {
    return res.status(400).json({ success: false, message: "Invalid identifier.", code: "INVALID_ID" })
  }

  const status = Number(error?.status) || 500
  const isOperational = error instanceof AppError || status < 500

  if (!isOperational) {
    console.error("[error]", req.method, req.originalUrl, error)
  }

  const body = {
    success: false,
    message: isOperational ? error.message : "Something went wrong on the server. Please try again.",
    code: error?.code && typeof error.code === "string" ? error.code : "SERVER_ERROR",
  }
  if (error?.details) body.details = error.details
  if (!env.isProd && !isOperational) body.stack = error?.stack

  res.status(status).json(body)
}
