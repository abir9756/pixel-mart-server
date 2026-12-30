// HTTP handlers for buyer and admin review endpoints.
import { z } from "zod"

import { asyncHandler } from "../../utils/AppError.js"
import * as service from "./review.service.js"

const rating = z.number({ error: "Choose a rating from 1 to 5." }).int().min(1, "Rating must be between 1 and 5.").max(5, "Rating must be between 1 and 5.")

export const createReviewSchema = z.object({
  productId: z.string().trim().min(1, "Product is required."),
  rating,
  comment: z.string().trim().min(3, "Write at least 3 characters.").max(1000, "Comment cannot exceed 1000 characters."),
})

export const updateReviewSchema = z.object({
  rating: rating.optional(),
  comment: z.string().trim().min(3).max(1000).optional(),
})

export const adminDeleteSchema = z.object({
  reason: z.string().trim().min(3, "A moderation reason is required.").max(500),
})

export const buyerList = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.listBuyerReviews(req.userId)) })
})

export const eligibility = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.listEligibleReviews(req.userId)) })
})

export const create = asyncHandler(async (req, res) => {
  const review = await service.createReview(req.user, req.body)
  res.status(201).json({ success: true, message: "Thank you! Your review has been published.", review })
})

export const update = asyncHandler(async (req, res) => {
  const review = await service.updateReview(req.userId, req.params.id, req.body)
  res.json({ success: true, message: "Review updated.", review })
})

export const remove = asyncHandler(async (req, res) => {
  const result = await service.deleteReview(req.userId, req.params.id)
  res.json({ success: true, message: "Review deleted.", ...result })
})

export const adminList = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.listAdminReviews(req.query)) })
})

export const adminRemove = asyncHandler(async (req, res) => {
  const result = await service.adminDeleteReview(req.params.id, req.body?.reason)
  res.json({ success: true, message: "Review removed and the product rating recalculated.", ...result })
})
