// Seller business logic: applications, profile, product lifecycle, sales,
// earnings and reviews. Everything is scoped to the authenticated seller id.
import { ObjectId } from "mongodb"

import { BUCKETS, COLLECTIONS, col } from "../../config/db.js"
import { env } from "../../config/env.js"
import { AppError } from "../../utils/AppError.js"
import {
  buildPagination,
  calcFinalPrice,
  clampInt,
  escapeRegex,
  formatBytes,
  round2,
  slugify,
  toIso,
  toNumber,
  toObjectId,
  uniqueStrings,
} from "../../utils/helpers.js"
import {
  productCard,
  publicCreator,
  publicUser,
  reviewDto,
  sellerProductDto,
} from "../../utils/serializers.js"
import { deleteFile, getFileInfo } from "../../services/gridfs.js"
import { pushNotification } from "../../services/notifications.js"
import {
  PROJECT_STAGE,
  PUBLIC_LOOKUP_STAGES,
} from "../products/product.service.js"

const OBJECT_ID_RE = /^[a-fA-F0-9]{24}$/

// --------------------------- Seller application ----------------------------
export async function submitSellerApplication(user, payload) {
  const storeName = String(payload.storeName ?? "").trim()
  const storeDescription = String(payload.storeDescription ?? "").trim()
  const current = user.sellerApplication

  if (current?.status === "pending") {
    throw new AppError(409, "You already have a seller application awaiting review.", "APPLICATION_PENDING")
  }
  if (current?.status === "approved" || user.role === "seller") {
    throw new AppError(409, "Your account is already a seller account.", "ALREADY_SELLER")
  }

  const now = new Date()
  const sellerApplication = {
    storeName,
    storeDescription,
    status: "pending",
    submittedAt: now,
    reviewedAt: null,
    reviewedBy: null,
    rejectionReason: "",
  }
  const updated = await col(COLLECTIONS.users).findOneAndUpdate(
    { _id: user._id, role: "buyer", "sellerApplication.status": { $ne: "pending" } },
    { $set: { sellerApplication, storeName, storeDescription, updatedAt: now } },
    { returnDocument: "after" }
  )
  if (!updated) {
    throw new AppError(409, "Your application could not be submitted. It may already be pending.", "APPLICATION_CONFLICT")
  }
  return publicUser(updated)
}

export function getApplicationStatus(user) {
  return {
    role: user.role,
    sellerApplication: publicUser(user).sellerApplication,
  }
}

// ------------------------------ Seller profile -----------------------------
export async function updateSellerProfile(userId, payload) {
  const _id = toObjectId(userId)
  const update = {}
  if (payload.name !== undefined) {
    const name = String(payload.name).trim()
    if (name.length < 2 || name.length > 80) throw new AppError(422, "Name must be between 2 and 80 characters.", "VALIDATION_ERROR")
    update.name = name
  }
  if (payload.storeName !== undefined) {
    const storeName = String(payload.storeName).trim()
    if (storeName.length < 2 || storeName.length > 60) throw new AppError(422, "Store name must be between 2 and 60 characters.", "VALIDATION_ERROR")
    update.storeName = storeName
  }
  if (payload.storeDescription !== undefined) {
    const value = String(payload.storeDescription).trim()
    if (value.length > 1000) throw new AppError(422, "Store description cannot exceed 1000 characters.", "VALIDATION_ERROR")
    update.storeDescription = value
  }
  if (payload.bio !== undefined) {
    const value = String(payload.bio).trim()
    if (value.length > 500) throw new AppError(422, "Bio cannot exceed 500 characters.", "VALIDATION_ERROR")
    update.bio = value
  }
  if (payload.phone !== undefined) {
    const phone = String(payload.phone ?? "").trim()
    if (phone && !/^[+()\-\s\d]{6,20}$/.test(phone)) throw new AppError(422, "Enter a valid phone number.", "VALIDATION_ERROR")
    update.phone = phone
  }
  if (payload.profileImage !== undefined) {
    const image = String(payload.profileImage ?? "").trim()
    if (image && !/^(https?:\/\/|\/api\/images\/|\/images\/)/i.test(image)) {
      throw new AppError(422, "Profile image must be a valid image URL.", "VALIDATION_ERROR")
    }
    update.profileImage = image
    update.image = image
  }
  update.updatedAt = new Date()
  const updated = await col(COLLECTIONS.users).findOneAndUpdate(
    { _id },
    { $set: update },
    { returnDocument: "after" }
  )
  if (!updated) throw new AppError(404, "Seller not found.", "NOT_FOUND")
  const approvedProducts = await col(COLLECTIONS.products).countDocuments({
    sellerId: _id,
    status: "approved",
  })
  return { user: publicUser(updated), approvedProducts }
}

// --------------------------- Seller product helpers -------------------------
function normalizeImageUrl(value, field) {
  const url = String(value ?? "").trim()
  if (!url) throw new AppError(422, `${field} is required.`, "VALIDATION_ERROR")
  if (!/^(https?:\/\/|\/api\/images\/|\/images\/)/i.test(url)) {
    throw new AppError(422, `${field} must be an uploaded image or a valid URL.`, "VALIDATION_ERROR")
  }
  if (url.length > 600) throw new AppError(422, `${field} is too long.`, "VALIDATION_ERROR")
  return url
}

async function assertDigitalFile(fileKey, sellerId, excludeProductId = null) {
  const key = String(fileKey ?? "").trim()
  if (!OBJECT_ID_RE.test(key)) throw new AppError(422, "Upload the digital product file before saving.", "VALIDATION_ERROR")
  const info = await getFileInfo(BUCKETS.digitalFiles, key)
  if (!info) throw new AppError(422, "The uploaded digital file could not be found. Please upload it again.", "FILE_NOT_FOUND")
  if (info.metadata?.uploadedBy && String(info.metadata.uploadedBy) !== String(sellerId)) {
    throw new AppError(403, "You can only attach files that you uploaded.", "FORBIDDEN")
  }
  const filter = { digitalFileKey: key }
  if (excludeProductId) filter._id = { $ne: excludeProductId }
  const inUse = await col(COLLECTIONS.products).findOne(filter, { projection: { _id: 1 } })
  if (inUse) throw new AppError(409, "That file is already attached to another product.", "FILE_IN_USE")
  return info
}

async function generateUniqueSlug(name, excludeId = null) {
  const base = slugify(name) || "digital-product"
  const collection = col(COLLECTIONS.products)
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`
    const filter = { slug: candidate }
    if (excludeId) filter._id = { $ne: excludeId }
    const exists = await collection.findOne(filter, { projection: { _id: 1 } })
    if (!exists) return candidate
  }
  return `${base}-${Date.now().toString(36)}`
}

async function getOwnedProduct(sellerId, productId) {
  const _id = toObjectId(productId)
  if (!_id) throw new AppError(400, "Invalid product id.", "INVALID_ID")
  const doc = await col(COLLECTIONS.products).findOne({ _id, sellerId: toObjectId(sellerId) })
  if (!doc) throw new AppError(404, "Product not found in your store.", "NOT_FOUND")
  return doc
}

// Seller-owned product projection: same card fields plus the owner-only
// metadata needed to edit a listing (never the raw storage key itself).
const SELLER_PROJECT_STAGE = {
  $project: {
    ...PROJECT_STAGE.$project,
    previewImages: 1,
    digitalFileKey: 1,
    fileName: 1,
    description: 1,
  },
}

async function hydrateProducts(docs) {
  if (!docs.length) return []
  const ids = docs.map((doc) => doc._id)
  const row = await col(COLLECTIONS.products)
    .aggregate([
      { $match: { _id: { $in: ids } } },
      ...PUBLIC_LOOKUP_STAGES,
      SELLER_PROJECT_STAGE,
    ])
    .toArray()
  const hydrated = new Map(row.map((doc) => [String(doc._id), doc]))
  return docs.map((doc) => sellerProductDto(hydrated.get(String(doc._id)) ?? doc))
}

// ----------------------------- Seller products -----------------------------
export async function createSellerProduct(seller, payload) {
  const name = String(payload.name ?? "").trim()
  if (name.length < 3 || name.length > 100) throw new AppError(422, "Product name must be between 3 and 100 characters.", "VALIDATION_ERROR")
  const shortDescription = String(payload.shortDescription ?? "").trim()
  if (shortDescription.length < 10 || shortDescription.length > 200) {
    throw new AppError(422, "Short description must be between 10 and 200 characters.", "VALIDATION_ERROR")
  }
  const description = String(payload.description ?? "").trim()
  if (description.length < 20 || description.length > 8000) {
    throw new AppError(422, "Full description must be between 20 and 8000 characters.", "VALIDATION_ERROR")
  }

  const categoryId = toObjectId(payload.categoryId)
  if (!categoryId) throw new AppError(422, "Choose a product category.", "VALIDATION_ERROR")
  const category = await col(COLLECTIONS.categories).findOne({ _id: categoryId, isActive: true })
  if (!category) throw new AppError(422, "The selected category does not exist or is inactive.", "VALIDATION_ERROR")

  const regularPrice = round2(payload.regularPrice)
  if (!(regularPrice > 0) || regularPrice > 100000) {
    throw new AppError(422, "Regular price must be greater than 0 and at most 100,000.", "VALIDATION_ERROR")
  }
  let discountPrice = null
  if (payload.discountPrice !== undefined && payload.discountPrice !== null && payload.discountPrice !== "") {
    discountPrice = round2(payload.discountPrice)
    if (discountPrice < 0) throw new AppError(422, "Discount price cannot be negative.", "VALIDATION_ERROR")
    if (discountPrice >= regularPrice) {
      throw new AppError(422, "Discount price must be lower than the regular price.", "VALIDATION_ERROR")
    }
  }
  const finalPrice = calcFinalPrice(regularPrice, discountPrice)

  const thumbnail = normalizeImageUrl(payload.thumbnail, "Thumbnail image")
  const previewImages = (Array.isArray(payload.previewImages) ? payload.previewImages : [])
    .slice(0, 6)
    .map((url, index) => normalizeImageUrl(url, `Preview image ${index + 1}`))
  const tags = uniqueStrings(payload.tags, { max: 10, maxLength: 30 })
  if (tags.length === 0) throw new AppError(422, "Add at least one tag so buyers can find your product.", "VALIDATION_ERROR")
  const fileType = String(payload.fileType ?? "").trim().toUpperCase().slice(0, 20)
  if (!fileType) throw new AppError(422, "File type is required.", "VALIDATION_ERROR")

  const info = await assertDigitalFile(payload.digitalFileKey, seller._id)
  const fileSize = formatBytes(info.length)
  const fileName = info.metadata?.originalName || info.filename || "digital-product-file"

  const now = new Date()
  const slug = await generateUniqueSlug(name)
  const doc = {
    name,
    slug,
    shortDescription,
    description,
    categoryId,
    sellerId: seller._id,
    thumbnail,
    previewImages,
    digitalFileKey: String(info._id),
    fileName,
    regularPrice,
    discountPrice,
    finalPrice,
    tags,
    fileType,
    fileSize,
    status: "pending",
    totalSales: 0,
    averageRating: 0,
    totalReviews: 0,
    rejectionReason: "",
    isFeatured: false,
    createdAt: now,
    updatedAt: now,
  }
  const result = await col(COLLECTIONS.products).insertOne(doc)
  doc._id = result.insertedId
  const [hydrated] = await hydrateProducts([doc])
  return hydrated
}

export async function listSellerProducts(sellerId, query = {}) {
  const ownerId = toObjectId(sellerId)
  const page = clampInt(query.page, { min: 1, max: 10000, fallback: 1 })
  const limit = clampInt(query.limit, { min: 1, max: 50, fallback: 10 })
  const match = { sellerId: ownerId }

  if (query.status && ["pending", "approved", "rejected", "archived"].includes(query.status)) {
    match.status = query.status
  }
  if (query.categoryId) {
    const categoryId = toObjectId(query.categoryId)
    if (!categoryId) throw new AppError(422, "Invalid category filter.", "VALIDATION_ERROR")
    match.categoryId = categoryId
  }
  const search = String(query.search ?? "").trim().slice(0, 120)
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" }
    match.$or = [{ name: rx }, { shortDescription: rx }, { tags: rx }, { fileType: rx }]
  }

  const sorts = {
    newest: { createdAt: -1, _id: -1 },
    oldest: { createdAt: 1, _id: 1 },
    "sales-desc": { totalSales: -1, _id: 1 },
    "price-desc": { finalPrice: -1, _id: 1 },
    "price-asc": { finalPrice: 1, _id: 1 },
    name: { name: 1, _id: 1 },
  }
  const sort = sorts[query.sort] ?? sorts.newest

  const collection = col(COLLECTIONS.products)
  const [total, docs] = await Promise.all([
    collection.countDocuments(match),
    collection.find(match).sort(sort).skip((page - 1) * limit).limit(limit).toArray(),
  ])
  const products = await hydrateProducts(docs)
  return {
    products,
    pagination: buildPagination({ page, limit, total }),
    statusCounts: await getSellerStatusCounts(ownerId),
  }
}

export async function getSellerStatusCounts(ownerId) {
  const rows = await col(COLLECTIONS.products)
    .aggregate([
      { $match: { sellerId: ownerId } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ])
    .toArray()
  const counts = { pending: 0, approved: 0, rejected: 0, archived: 0, total: 0 }
  for (const row of rows) {
    counts[row._id] = row.count
    counts.total += row.count
  }
  return counts
}

export async function getSellerProduct(sellerId, productId) {
  const doc = await getOwnedProduct(sellerId, productId)
  const [hydrated] = await hydrateProducts([doc])
  return hydrated
}

export async function updateSellerProduct(sellerId, productId, payload) {
  const existing = await getOwnedProduct(sellerId, productId)
  if (existing.status === "archived") {
    throw new AppError(409, "Restore this archived product before editing it.", "PRODUCT_ARCHIVED")
  }

  const update = { updatedAt: new Date(), status: "pending", rejectionReason: "", isFeatured: false }
  if (payload.name !== undefined) {
    const name = String(payload.name).trim()
    if (name.length < 3 || name.length > 100) throw new AppError(422, "Product name must be between 3 and 100 characters.", "VALIDATION_ERROR")
    if (name !== existing.name) update.slug = await generateUniqueSlug(name, existing._id)
    update.name = name
  }
  if (payload.shortDescription !== undefined) {
    const value = String(payload.shortDescription).trim()
    if (value.length < 10 || value.length > 200) throw new AppError(422, "Short description must be between 10 and 200 characters.", "VALIDATION_ERROR")
    update.shortDescription = value
  }
  if (payload.description !== undefined) {
    const value = String(payload.description).trim()
    if (value.length < 20 || value.length > 8000) throw new AppError(422, "Full description must be between 20 and 8000 characters.", "VALIDATION_ERROR")
    update.description = value
  }
  if (payload.categoryId !== undefined) {
    const categoryId = toObjectId(payload.categoryId)
    if (!categoryId) throw new AppError(422, "Choose a valid category.", "VALIDATION_ERROR")
    const category = await col(COLLECTIONS.categories).findOne({ _id: categoryId, isActive: true })
    if (!category) throw new AppError(422, "The selected category does not exist or is inactive.", "VALIDATION_ERROR")
    update.categoryId = categoryId
  }
  if (payload.thumbnail !== undefined) update.thumbnail = normalizeImageUrl(payload.thumbnail, "Thumbnail image")
  if (payload.previewImages !== undefined) {
    update.previewImages = (Array.isArray(payload.previewImages) ? payload.previewImages : [])
      .slice(0, 6)
      .map((url, index) => normalizeImageUrl(url, `Preview image ${index + 1}`))
  }
  if (payload.tags !== undefined) {
    const tags = uniqueStrings(payload.tags, { max: 10, maxLength: 30 })
    if (!tags.length) throw new AppError(422, "Add at least one tag.", "VALIDATION_ERROR")
    update.tags = tags
  }
  if (payload.fileType !== undefined) {
    const fileType = String(payload.fileType).trim().toUpperCase().slice(0, 20)
    if (!fileType) throw new AppError(422, "File type is required.", "VALIDATION_ERROR")
    update.fileType = fileType
  }

  if (payload.regularPrice !== undefined || payload.discountPrice !== undefined) {
    const regularPrice = round2(payload.regularPrice ?? existing.regularPrice)
    if (!(regularPrice > 0) || regularPrice > 100000) {
      throw new AppError(422, "Regular price must be greater than 0 and at most 100,000.", "VALIDATION_ERROR")
    }
    const rawDiscount = payload.discountPrice !== undefined ? payload.discountPrice : existing.discountPrice
    let discountPrice = null
    if (rawDiscount !== null && rawDiscount !== undefined && rawDiscount !== "") {
      discountPrice = round2(rawDiscount)
      if (discountPrice < 0) throw new AppError(422, "Discount price cannot be negative.", "VALIDATION_ERROR")
      if (discountPrice >= regularPrice) throw new AppError(422, "Discount price must be lower than the regular price.", "VALIDATION_ERROR")
    }
    update.regularPrice = regularPrice
    update.discountPrice = discountPrice
    update.finalPrice = calcFinalPrice(regularPrice, discountPrice)
  }

  if (payload.digitalFileKey && payload.digitalFileKey !== existing.digitalFileKey) {
    const info = await assertDigitalFile(payload.digitalFileKey, sellerId, existing._id)
    update.digitalFileKey = String(info._id)
    update.fileName = info.metadata?.originalName || info.filename || "digital-product-file"
    update.fileSize = formatBytes(info.length)
  }

  const updated = await col(COLLECTIONS.products).findOneAndUpdate(
    { _id: existing._id, sellerId: existing.sellerId, status: { $ne: "archived" } },
    { $set: update },
    { returnDocument: "after" }
  )
  if (!updated) throw new AppError(409, "Product could not be updated because its status changed. Refresh and try again.", "CONFLICT")
  const [hydrated] = await hydrateProducts([updated])
  return hydrated
}

export async function deleteSellerProduct(sellerId, productId) {
  const doc = await getOwnedProduct(sellerId, productId)
  await col(COLLECTIONS.products).deleteOne({ _id: doc._id, sellerId: doc.sellerId })
  // Remove the private file only when no order references it and no other
  // product reuses the key. Order snapshots keep working for past buyers.
  const referencedByOrder = await col(COLLECTIONS.orders).findOne(
    { "items.digitalFileKey": doc.digitalFileKey },
    { projection: { _id: 1 } }
  )
  const referencedByProduct = await col(COLLECTIONS.products).findOne(
    { digitalFileKey: doc.digitalFileKey },
    { projection: { _id: 1 } }
  )
  if (!referencedByOrder && !referencedByProduct) {
    await deleteFile(BUCKETS.digitalFiles, doc.digitalFileKey)
  }
  return { id: String(doc._id) }
}

export async function archiveSellerProduct(sellerId, productId) {
  const doc = await getOwnedProduct(sellerId, productId)
  if (doc.status === "archived") return { id: String(doc._id), status: "archived" }
  await col(COLLECTIONS.products).updateOne(
    { _id: doc._id, sellerId: doc.sellerId },
    { $set: { status: "archived", isFeatured: false, updatedAt: new Date() } }
  )
  return { id: String(doc._id), status: "archived" }
}

export async function restoreSellerProduct(sellerId, productId) {
  const doc = await getOwnedProduct(sellerId, productId)
  if (doc.status !== "archived") return { id: String(doc._id), status: doc.status }
  await col(COLLECTIONS.products).updateOne(
    { _id: doc._id, sellerId: doc.sellerId },
    { $set: { status: "pending", rejectionReason: "", updatedAt: new Date() } }
  )
  return { id: String(doc._id), status: "pending" }
}

// ------------------------------- Seller sales -------------------------------
// Only verified, successfully paid & completed orders count as sales.
const PAID_COMPLETED_MATCH = { paymentStatus: "paid", orderStatus: "completed" }

export async function getSellerSales(sellerId, query = {}) {
  const ownerId = toObjectId(sellerId)
  const page = clampInt(query.page, { min: 1, max: 10000, fallback: 1 })
  const limit = clampInt(query.limit, { min: 1, max: 50, fallback: 10 })
  const basePipeline = [
    { $match: PAID_COMPLETED_MATCH },
    { $unwind: "$items" },
    { $match: { "items.sellerId": ownerId } },
  ]

  const [rows, summaryRows, salesCount] = await Promise.all([
    col(COLLECTIONS.orders)
      .aggregate([
        ...basePipeline,
        { $sort: { paidAt: -1, createdAt: -1, _id: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        {
          $project: {
            orderId: "$_id",
            orderNumber: 1,
            createdAt: 1,
            paidAt: 1,
            productId: "$items.productId",
            productName: "$items.productName",
            productSlug: "$items.productSlug",
            productThumbnail: "$items.productThumbnail",
            quantity: { $ifNull: ["$items.quantity", 1] },
            grossSale: "$items.finalPrice",
            commission: "$items.commission",
            sellerEarnings: "$items.sellerEarnings",
          },
        },
      ])
      .toArray(),
    col(COLLECTIONS.orders)
      .aggregate([
        ...basePipeline,
        {
          $group: {
            _id: null,
            totalItems: { $sum: { $ifNull: ["$items.quantity", 1] } },
            grossSales: { $sum: "$items.finalPrice" },
            commission: { $sum: "$items.commission" },
            sellerEarnings: { $sum: "$items.sellerEarnings" },
            orderIds: { $addToSet: "$_id" },
          },
        },
      ])
      .toArray(),
    countSellerSales(basePipeline),
  ])
  const summary = summaryRows[0] ?? { totalItems: 0, grossSales: 0, commission: 0, sellerEarnings: 0, orderIds: [] }
  const total = summary.totalItems ?? 0
  const saleCount = salesCount ?? 0

  return {
    sales: rows.map((row) => ({
      orderId: String(row.orderId),
      orderNumber: row.orderNumber ?? String(row.orderId).slice(-8).toUpperCase(),
      productId: String(row.productId ?? ""),
      productName: row.productName ?? "",
      productSlug: row.productSlug ?? "",
      productThumbnail: row.productThumbnail ?? "",
      quantity: Math.max(1, Math.floor(toNumber(row.quantity, 1))),
      grossSale: round2(row.grossSale),
      commission: round2(row.commission),
      sellerEarnings: round2(row.sellerEarnings),
      date: toIso(row.paidAt ?? row.createdAt),
    })),
    summary: {
      totalSales: total,
      totalOrders: summary.orderIds?.length ?? 0,
      grossSales: round2(summary.grossSales),
      platformCommission: round2(summary.commission),
      netEarnings: round2(summary.sellerEarnings),
      commissionRate: env.platformCommissionRate,
      sellerShareRate: env.sellerShareRate,
    },
    pagination: buildPagination({ page, limit, total: saleCount }),
  }
}

async function countSellerSales(basePipeline) {
  const [row] = await col(COLLECTIONS.orders)
    .aggregate([...basePipeline, { $count: "total" }])
    .toArray()
  return row?.total ?? 0
}

export async function getSellerReviews(sellerId, query = {}) {
  const ownerId = toObjectId(sellerId)
  const page = clampInt(query.page, { min: 1, max: 10000, fallback: 1 })
  const limit = clampInt(query.limit, { min: 1, max: 50, fallback: 10 })

  const match = {}
  if (query.productId) {
    const productId = toObjectId(query.productId)
    if (!productId) throw new AppError(422, "Invalid product filter.", "VALIDATION_ERROR")
    const owned = await col(COLLECTIONS.products).findOne(
      { _id: productId, sellerId: ownerId },
      { projection: { _id: 1 } }
    )
    if (!owned) return { reviews: [], pagination: buildPagination({ page, limit, total: 0 }), products: [] }
    match.productId = productId
  }
  if (query.rating) {
    const rating = Number(query.rating)
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new AppError(422, "Rating filter must be between 1 and 5.", "VALIDATION_ERROR")
    match.rating = rating
  }

  const pipeline = [
    {
      $lookup: {
        from: COLLECTIONS.products,
        localField: "productId",
        foreignField: "_id",
        as: "productDoc",
        pipeline: [{ $project: { name: 1, slug: 1, thumbnail: 1, sellerId: 1 } }],
      },
    },
    { $unwind: "$productDoc" },
    { $match: { "productDoc.sellerId": ownerId } },
    { $match: match },
  ]
  const [totalRows, docs, productRows] = await Promise.all([
    col(COLLECTIONS.reviews).aggregate([...pipeline, { $count: "total" }]).toArray(),
    col(COLLECTIONS.reviews)
      .aggregate([
        ...pipeline,
        { $sort: { createdAt: -1, _id: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        {
          $lookup: {
            from: COLLECTIONS.users,
            localField: "buyerId",
            foreignField: "_id",
            as: "buyerDoc",
            pipeline: [{ $project: { name: 1, profileImage: 1, image: 1 } }],
          },
        },
        { $unwind: { path: "$buyerDoc", preserveNullAndEmptyArrays: true } },
      ])
      .toArray(),
    col(COLLECTIONS.products)
      .find({ sellerId: ownerId }, { projection: { name: 1, slug: 1, thumbnail: 1, totalReviews: 1, averageRating: 1 } })
      .sort({ name: 1 })
      .toArray(),
  ])
  const total = totalRows[0]?.total ?? 0

  return {
    reviews: docs.map((doc) =>
      reviewDto({ ...doc, product: doc.productDoc, buyer: doc.buyerDoc })
    ),
    pagination: buildPagination({ page, limit, total }),
    products: productRows.map((p) => ({
      id: String(p._id), name: p.name, slug: p.slug, thumbnail: p.thumbnail ?? "",
      totalReviews: p.totalReviews ?? 0, averageRating: p.averageRating ?? 0,
    })),
  }
}

// --------------------------- Public seller profile --------------------------
export async function getPublicSellerProfile(sellerId) {
  const ownerId = toObjectId(sellerId)
  if (!ownerId) throw new AppError(404, "Creator not found.", "NOT_FOUND")
  const user = await col(COLLECTIONS.users).findOne({
    _id: ownerId,
    role: "seller",
    isBlocked: { $ne: true },
  })
  if (!user) throw new AppError(404, "Creator not found.", "NOT_FOUND")

  const docs = await col(COLLECTIONS.products)
    .aggregate([
      { $match: { sellerId: ownerId, status: "approved" } },
      { $sort: { totalSales: -1, averageRating: -1, _id: 1 } },
      ...PUBLIC_LOOKUP_STAGES,
      PROJECT_STAGE,
    ])
    .toArray()
  const products = docs.map(productCard)
  const totalSales = products.reduce((sum, product) => sum + product.totalSales, 0)
  const rated = products.filter((product) => product.totalReviews > 0)
  const totalReviews = rated.reduce((sum, product) => sum + product.totalReviews, 0)
  const weighted = rated.reduce((sum, product) => sum + product.averageRating * product.totalReviews, 0)

  return {
    seller: {
      ...publicCreator(user),
      storeDescription: user.storeDescription || "",
      bio: user.bio || "",
    },
    stats: {
      products: products.length,
      totalSales,
      totalReviews,
      averageRating: totalReviews ? Math.round((weighted / totalReviews) * 10) / 10 : 0,
      memberSince: toIso(user.createdAt),
    },
    products,
  }
}

export { PAID_COMPLETED_MATCH, getOwnedProduct, pushNotification }
