// HTTP handlers and validation schemas for admin endpoints.
import { z } from "zod"

import { asyncHandler } from "../../utils/AppError.js"
import * as service from "./admin.service.js"

export const roleSchema = z.object({
  role: z.enum(["admin", "buyer", "seller"], { error: "Role must be admin, buyer or seller." }),
})

export const blockSchema = z.object({
  blocked: z.boolean({ error: "Provide blocked: true or false." }),
})

export const rejectSchema = z.object({
  reason: z.string().trim().min(3, "A rejection reason is required.").max(500),
})

export const featureSchema = z.object({
  featured: z.boolean(),
})

const ACTION_SCHEMAS = {
  reject: rejectSchema,
  feature: featureSchema,
}

// ------------------------------- Users --------------------------------------
export const listUsers = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.listUsers(req.query)) })
})

export const getUser = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.getUserDetail(req.params.id)) })
})

export const changeRole = asyncHandler(async (req, res) => {
  const user = await service.changeUserRole(req.user, req.params.id, req.body.role)
  res.json({ success: true, message: "User role updated.", user })
})

export const setBlocked = asyncHandler(async (req, res) => {
  const user = await service.setUserBlocked(req.user, req.params.id, req.body.blocked)
  res.json({
    success: true,
    message: req.body.blocked ? "User blocked. They can no longer access authenticated features." : "User unblocked.",
    user,
  })
})

// ------------------------ Seller applications -------------------------------
export const listSellerApplications = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.listSellerApplications(req.query)) })
})

export const approveSeller = asyncHandler(async (req, res) => {
  const user = await service.reviewSellerApplication(req.user, req.params.userId, "approve")
  res.json({ success: true, message: "Seller application approved. The user is now a seller.", user })
})

export const rejectSeller = asyncHandler(async (req, res) => {
  const user = await service.reviewSellerApplication(req.user, req.params.userId, "reject", req.body?.reason)
  res.json({ success: true, message: "Seller application rejected with a reason.", user })
})

// --------------------------- Products moderation ----------------------------
export const listProducts = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.listAdminProducts(req.query)) })
})

export const productAction = asyncHandler(async (req, res) => {
  const action = req.params.action
  if (!["approve", "reject", "archive", "feature", "delete"].includes(action)) {
    return res.status(404).json({ success: false, message: "Unknown product action.", code: "NOT_FOUND" })
  }
  const actor = req.user
  if (action === "delete") {
    const result = await service.adminProductAction(actor, req.params.id, "delete")
    return res.json({ success: true, message: "Product permanently deleted.", ...result })
  }
  const schema = ACTION_SCHEMAS[action]
  let payload = {}
  if (schema) {
    const parsed = schema.safeParse(req.body ?? {})
    if (!parsed.success) {
      return res.status(422).json({
        success: false,
        message: parsed.error.issues[0]?.message || "Validation failed.",
        code: "VALIDATION_ERROR",
      })
    }
    payload = parsed.data
  }
  const result = await service.adminProductAction(actor, req.params.id, action, payload)
  const messages = {
    approve: "Product approved and published to the marketplace.",
    reject: "Product rejected with a reason for the seller.",
    archive: "Product archived and removed from public listings.",
    feature: payload.featured ? "Product marked as featured." : "Product removed from featured.",
  }
  res.json({ success: true, message: messages[action], ...result })
})

export const deleteProduct = asyncHandler(async (req, res) => {
  const result = await service.adminProductAction(req.user, req.params.id, "delete")
  res.json({ success: true, message: "Product permanently deleted.", ...result })
})

// ------------------------------- Orders -------------------------------------
export const listOrders = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.listAdminOrders(req.query)) })
})

export const getOrder = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.getAdminOrder(req.params.id)) })
})
