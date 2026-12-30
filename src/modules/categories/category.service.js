// Business logic for categories.
import { COLLECTIONS, col } from "../../config/db.js"
import { AppError } from "../../utils/AppError.js"
import { slugify, toObjectId, toIso } from "../../utils/helpers.js"
import { listCategories } from "../products/product.service.js"

function adminCategoryDto(doc) {
  return {
    id: String(doc._id), name: doc.name, slug: doc.slug, description: doc.description ?? "",
    image: doc.image ?? "", isActive: doc.isActive !== false, createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  }
}

export async function getPublicCategories(withCounts = false) {
  return listCategories({ withCounts })
}

export async function listAllCategories() {
  const docs = await col(COLLECTIONS.categories).find({}).sort({ name: 1 }).toArray()
  const counts = await col(COLLECTIONS.products)
    .aggregate([{ $group: { _id: "$categoryId", count: { $sum: 1 } } }])
    .toArray()
  const map = new Map(counts.map((row) => [String(row._id), row.count]))
  return docs.map((doc) => ({ ...adminCategoryDto(doc), productCount: map.get(String(doc._id)) ?? 0 }))
}

export async function createCategory(payload) {
  const name = String(payload.name ?? "").trim()
  const slug = slugify(payload.slug || name)
  if (!slug) throw new AppError(422, "Category name must contain letters or numbers.", "VALIDATION_ERROR")
  const now = new Date()
  const doc = {
    name, slug,
    description: String(payload.description ?? "").trim(),
    image: String(payload.image ?? "").trim(),
    isActive: payload.isActive !== false,
    createdAt: now, updatedAt: now,
  }
  const result = await col(COLLECTIONS.categories).insertOne(doc)
  return adminCategoryDto({ ...doc, _id: result.insertedId })
}

export async function updateCategory(id, payload) {
  const categoryId = toObjectId(id)
  if (!categoryId) throw new AppError(400, "Invalid category id.", "INVALID_ID")
  const update = {}
  if (payload.name !== undefined) update.name = String(payload.name).trim()
  if (payload.slug !== undefined || payload.name !== undefined) {
    update.slug = slugify(payload.slug || payload.name)
  }
  if (payload.description !== undefined) update.description = String(payload.description).trim()
  if (payload.image !== undefined) update.image = String(payload.image).trim()
  if (payload.isActive !== undefined) update.isActive = Boolean(payload.isActive)
  update.updatedAt = new Date()

  const updated = await col(COLLECTIONS.categories).findOneAndUpdate(
    { _id: categoryId }, { $set: update }, { returnDocument: "after" }
  )
  if (!updated) throw new AppError(404, "Category not found.", "NOT_FOUND")
  return adminCategoryDto(updated)
}

export async function deleteCategory(id) {
  const categoryId = toObjectId(id)
  if (!categoryId) throw new AppError(400, "Invalid category id.", "INVALID_ID")
  const inUse = await col(COLLECTIONS.products).countDocuments({ categoryId })
  if (inUse > 0) {
    throw new AppError(409, "This category still has products. Deactivate it instead of deleting.", "CATEGORY_IN_USE")
  }
  const result = await col(COLLECTIONS.categories).deleteOne({ _id: categoryId })
  if (!result.deletedCount) throw new AppError(404, "Category not found.", "NOT_FOUND")
  return { id: String(categoryId) }
}
