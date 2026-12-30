// HTTP handlers for checkout, verification and admin payment listing.
import { z } from "zod"

import { isStripeConfigured } from "../../config/env.js"
import { asyncHandler } from "../../utils/AppError.js"
import * as service from "./payment.service.js"

export const checkoutSchema = z.object({
  productIds: z.array(z.string().trim().min(1)).min(1, "Your cart is empty.").max(20),
})

export const sessionSchema = z.object({
  sessionId: z.string().trim().min(5, "Checkout session id is required.").max(200),
})

export const config = asyncHandler(async (req, res) => {
  res.json({ success: true, configured: isStripeConfigured() })
})

export const checkout = asyncHandler(async (req, res) => {
  const result = await service.createCheckoutSession(req.user, req.body)
  res.status(201).json({ success: true, ...result })
})

export const verifySession = asyncHandler(async (req, res) => {
  const result = await service.verifyCheckoutSession(req.user, req.body.sessionId)
  const messages = {
    paid: result.alreadyProcessed ? "Payment was already confirmed for this order." : "Payment confirmed. Your downloads are ready.",
    expired: "This checkout session expired before payment was completed.",
    processing: "Payment is still processing. Refresh this page in a moment.",
    open: "This checkout session has not been paid yet.",
    cancelled: "This order is no longer awaiting payment.",
  }
  res.json({ success: true, message: messages[result.status] || "Checkout status retrieved.", ...result })
})

export const cancelSession = asyncHandler(async (req, res) => {
  const result = await service.cancelCheckoutSession(req.user, req.body.sessionId)
  res.json({
    success: true,
    message: result.status === "paid" ? "This order was already paid." : "Checkout cancelled. No payment was taken.",
    ...result,
  })
})

export const adminList = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.listAdminPayments(req.query)) })
})
