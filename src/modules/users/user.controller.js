// HTTP handlers for the authenticated user's own profile, wishlist and alerts.
import { z } from "zod"

import { asyncHandler } from "../../utils/AppError.js"
import * as service from "./user.service.js"

export const updateProfileSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    email: z.string().trim().email("Enter a valid email address.").optional(),
    profileImage: z.string().trim().max(600).optional(),
    phone: z.string().trim().max(20).optional(),
    bio: z.string().trim().max(500).optional(),
  })
  .strict()

export const me = asyncHandler(async (req, res) => {
  res.json({ success: true, ...service.getMe(req.user) })
})

export const updateMe = asyncHandler(async (req, res) => {
  const user = await service.updateMyProfile(req.userId, req.body)
  res.json({ success: true, message: "Profile updated.", user })
})

export const notifications = asyncHandler(async (req, res) => {
  res.json({ success: true, ...service.listNotifications(req.user) })
})

export const readNotification = asyncHandler(async (req, res) => {
  const result = await service.markNotificationRead(req.userId, req.params.id)
  res.json({ success: true, ...result })
})

export const readAllNotifications = asyncHandler(async (req, res) => {
  const result = await service.markAllNotificationsRead(req.userId)
  res.json({ success: true, ...result })
})

export const wishlist = asyncHandler(async (req, res) => {
  res.json({ success: true, products: await service.getWishlist(req.userId) })
})

export const addWishlist = asyncHandler(async (req, res) => {
  const result = await service.addToWishlist(req.userId, req.params.productId)
  res.status(201).json({ success: true, message: "Added to your wishlist.", ...result })
})

export const removeWishlist = asyncHandler(async (req, res) => {
  const result = await service.removeFromWishlist(req.userId, req.params.productId)
  res.json({ success: true, message: "Removed from your wishlist.", ...result })
})
