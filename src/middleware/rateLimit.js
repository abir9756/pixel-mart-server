// Rate limiters for abuse-prone endpoints (auth is limited by Better Auth).
import { rateLimit } from "express-rate-limit"

const json = (message) => (req, res) =>
  res.status(429).json({ success: false, message, code: "RATE_LIMITED" })

export const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: json("Too many requests. Please slow down and try again shortly."),
})

export const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 15,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: json("The AI assistant is receiving too many requests. Please wait a moment."),
})

export const checkoutLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: json("Too many checkout attempts. Please wait a moment."),
})

export const writeLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: json("Too many requests. Please wait a moment and try again."),
})
