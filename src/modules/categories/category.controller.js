// HTTP handlers for category endpoints.
import { z } from "zod"

import { asyncHandler } from "../../utils/AppError.js"
import * as service from "./category.service.js"

export const categoryBodySchema = z.object({
  name: z.string().trim().min(2, "Category name is required.").max(60),
  slug: z.string().trim().max(80).optional(),
  description: z.string().trim().max(500).optional(),
  image: z.string().trim().max(500).optional(),
  isActive: z.boolean().optional(),
})

export const categoryUpdateSchema = categoryBodySchema.partial()

export const listPublic = asyncHandler(async (req, res) => {
  const withCounts = req.query.withCounts === "true"
  const categories = await service.getPublicCategories(withCounts)
  res.json({ success: true, categories })
})

export const listAdmin = asyncHandler(async (req, res) => {
  res.json({ success: true, categories: await service.listAllCategories() })
})

export const create = asyncHandler(async (req, res) => {
  const category = await service.createCategory(req.body)
  res.status(201).json({ success: true, message: "Category created.", category })
})

export const update = asyncHandler(async (req, res) => {
  const category = await service.updateCategory(req.params.id, req.body)
  res.json({ success: true, message: "Category updated.", category })
})

export const remove = asyncHandler(async (req, res) => {
  const deleted = await service.deleteCategory(req.params.id)
  res.json({ success: true, message: "Category deleted.", ...deleted })
})
