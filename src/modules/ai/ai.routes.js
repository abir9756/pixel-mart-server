import { Router } from "express"
import { z } from "zod"

import { isGeminiConfigured } from "../../config/env.js"
import { aiLimiter } from "../../middleware/rateLimit.js"
import { validate } from "../../middleware/validate.js"
import { asyncHandler } from "../../utils/AppError.js"
import { recommendProducts } from "./ai.service.js"

export const recommendSchema = z.object({
  query: z
    .string({ error: "Describe what you are looking for." })
    .trim()
    .min(2, "Describe what you are looking for in at least 2 characters.")
    .max(500, "Keep your request under 500 characters."),
})

export const aiRouter = Router()

aiRouter.get("/status", (req, res) => {
  res.json({ success: true, configured: isGeminiConfigured() })
})

aiRouter.post(
  "/recommend",
  aiLimiter,
  validate(recommendSchema),
  asyncHandler(async (req, res) => {
    const result = await recommendProducts(req.body.query)
    res.json({ success: true, ...result })
  })
)
