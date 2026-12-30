// HTTP handlers for public product endpoints.
import { asyncHandler } from "../../utils/AppError.js"
import * as service from "./product.service.js"

export const list = asyncHandler(async (req, res) => {
  const result = await service.listPublicProducts(req.query)
  res.json({ success: true, ...result })
})

export const featured = asyncHandler(async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 6, 1), 12)
  const products = await service.listFeaturedProducts(limit)
  res.json({ success: true, products })
})

export const trending = asyncHandler(async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 8, 1), 24)
  const products = await service.listTrendingProducts(limit)
  res.json({ success: true, products })
})

export const recent = asyncHandler(async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 8, 1), 24)
  const products = await service.listRecentProducts(limit)
  res.json({ success: true, products })
})

export const facets = asyncHandler(async (req, res) => {
  res.json({ success: true, facets: await service.listProductFacets() })
})

export const detail = asyncHandler(async (req, res) => {
  const product = await service.getPublicProduct(req.params.id, req.user)
  if (!product) {
    return res.status(404).json({ success: false, message: "Product not found or not available.", code: "NOT_FOUND" })
  }
  res.json({ success: true, product })
})

export const reviews = asyncHandler(async (req, res) => {
  const result = await service.listProductReviews(req.params.id, req.query)
  res.json({ success: true, ...result })
})
