// HTTP handlers for dashboard analytics (MongoDB aggregation results).
import { asyncHandler } from "../../utils/AppError.js"
import * as service from "./analytics.service.js"

export const adminOverview = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.getAdminOverview()) })
})

export const sellerOverview = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.getSellerOverview(req.userId)) })
})

export const buyerOverview = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.getBuyerOverview(req.userId)) })
})
