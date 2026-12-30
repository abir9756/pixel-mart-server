// HTTP handlers and validation schemas for seller endpoints.
import { z } from "zod"

import { asyncHandler } from "../../utils/AppError.js"
import { publicUser } from "../../utils/serializers.js"
import { getSellerOverview } from "../analytics/analytics.service.js"
import * as service from "./seller.service.js"

const price = z.number({ error: "Enter a valid price." }).finite().min(0).max(100000)

export const applicationSchema = z.object({
  storeName: z.string().trim().min(2, "Store name must be at least 2 characters.").max(60),
  storeDescription: z
    .string()
    .trim()
    .min(20, "Describe your store in at least 20 characters.")
    .max(1000),
})

export const productCreateSchema = z.object({
  name: z.string().trim().min(3, "Product name must be at least 3 characters.").max(100),
  categoryId: z.string().trim().min(1, "Choose a category."),
  shortDescription: z.string().trim().min(10, "Short description must be at least 10 characters.").max(200),
  description: z.string().trim().min(20, "Full description must be at least 20 characters.").max(8000),
  thumbnail: z.string().trim().min(1, "Thumbnail image is required.").max(600),
  previewImages: z.array(z.string().trim().min(1).max(600)).max(6).optional().default([]),
  digitalFileKey: z.string().trim().min(1, "Upload the digital product file."),
  regularPrice: price.refine((value) => value > 0, "Regular price must be greater than 0."),
  discountPrice: price.nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(30)).min(1, "Add at least one tag.").max(10),
  fileType: z.string().trim().min(1, "File type is required.").max(20),
})

export const productUpdateSchema = productCreateSchema.partial()

export const sellerProfileSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    storeName: z.string().trim().min(2).max(60).optional(),
    storeDescription: z.string().trim().max(1000).optional(),
    bio: z.string().trim().max(500).optional(),
    phone: z.string().trim().max(20).optional(),
    profileImage: z.string().trim().max(600).optional(),
  })
  .strict()

export const apply = asyncHandler(async (req, res) => {
  const user = await service.submitSellerApplication(req.user, req.body)
  res.status(201).json({ success: true, message: "Your seller application has been submitted for review.", user })
})

export const applicationStatus = asyncHandler(async (req, res) => {
  res.json({ success: true, ...service.getApplicationStatus(req.user) })
})

export const overview = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await getSellerOverview(req.userId)) })
})

export const profile = asyncHandler(async (req, res) => {
  const approvedProducts = await service.getSellerStatusCounts(req.user._id)
  res.json({
    success: true,
    profile: publicUser(req.user),
    stats: { approvedProducts: approvedProducts.approved, totalProducts: approvedProducts.total },
  })
})

export const updateProfile = asyncHandler(async (req, res) => {
  const result = await service.updateSellerProfile(req.userId, req.body)
  res.json({ success: true, message: "Store profile updated.", ...result })
})

export const listProducts = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.listSellerProducts(req.userId, req.query)) })
})

export const createProduct = asyncHandler(async (req, res) => {
  const product = await service.createSellerProduct(req.user, req.body)
  res.status(201).json({
    success: true,
    message: "Product submitted for admin review. It will appear in the marketplace once approved.",
    product,
  })
})

export const getProduct = asyncHandler(async (req, res) => {
  res.json({ success: true, product: await service.getSellerProduct(req.userId, req.params.id) })
})

export const updateProduct = asyncHandler(async (req, res) => {
  const product = await service.updateSellerProduct(req.userId, req.params.id, req.body)
  res.json({
    success: true,
    message: "Product updated and sent back to admin review.",
    product,
  })
})

export const deleteProduct = asyncHandler(async (req, res) => {
  const result = await service.deleteSellerProduct(req.userId, req.params.id)
  res.json({ success: true, message: "Product deleted.", ...result })
})

export const archiveProduct = asyncHandler(async (req, res) => {
  const result = await service.archiveSellerProduct(req.userId, req.params.id)
  res.json({ success: true, message: "Product archived.", ...result })
})

export const restoreProduct = asyncHandler(async (req, res) => {
  const result = await service.restoreSellerProduct(req.userId, req.params.id)
  res.json({ success: true, message: "Product restored and sent for review.", ...result })
})

export const sales = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.getSellerSales(req.userId, req.query)) })
})

export const earnings = asyncHandler(async (req, res) => {
  const result = await service.getSellerSales(req.userId, { ...req.query, limit: 12 })
  const { getSellerEarningsBreakdown } = await import("../analytics/analytics.service.js")
  const breakdown = await getSellerEarningsBreakdown(req.userId)
  res.json({
    success: true,
    summary: result.summary,
    history: result.sales,
    pagination: result.pagination,
    monthly: breakdown.monthly,
  })
})

export const reviews = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.getSellerReviews(req.userId, req.query)) })
})

// Public: GET /api/sellers/:id
export const publicProfile = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.getPublicSellerProfile(req.params.id)) })
})
