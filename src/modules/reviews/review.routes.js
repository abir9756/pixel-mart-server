import { Router } from "express"

import { writeLimiter } from "../../middleware/rateLimit.js"
import { validate } from "../../middleware/validate.js"
import { verifyAdmin, verifyBuyer } from "../../middleware/verifyToken.js"
import * as controller from "./review.controller.js"

// Mounted at /api/buyer/reviews
export const buyerReviewRouter = Router()
buyerReviewRouter.use(...verifyBuyer)
buyerReviewRouter.get("/", controller.buyerList)
buyerReviewRouter.get("/eligibility", controller.eligibility)
buyerReviewRouter.post("/", writeLimiter, validate(controller.createReviewSchema), controller.create)
buyerReviewRouter.patch("/:id", writeLimiter, validate(controller.updateReviewSchema), controller.update)
buyerReviewRouter.delete("/:id", writeLimiter, controller.remove)

// Mounted at /api/admin/reviews
export const adminReviewRouter = Router()
adminReviewRouter.use(...verifyAdmin)
adminReviewRouter.get("/", controller.adminList)
adminReviewRouter.delete("/:id", writeLimiter, validate(controller.adminDeleteSchema), controller.adminRemove)
