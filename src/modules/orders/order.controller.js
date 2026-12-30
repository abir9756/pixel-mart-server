// HTTP handlers for buyer orders.
import { asyncHandler } from "../../utils/AppError.js"
import * as service from "./order.service.js"

export const list = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.listBuyerOrders(req.userId, req.query)) })
})

export const detail = asyncHandler(async (req, res) => {
  res.json({ success: true, order: await service.getBuyerOrder(req.userId, req.params.id) })
})
