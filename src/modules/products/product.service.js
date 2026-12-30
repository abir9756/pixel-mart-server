// Public marketplace queries for products and categories.
//
// Every public query starts from { status: "approved" }. Search, filters,
// sorting and pagination are all executed by MongoDB, never in the browser.
import { ObjectId } from "mongodb"

import { COLLECTIONS, col } from "../../config/db.js"
import { AppError } from "../../utils/AppError.js"
import {
  buildPagination,
  clampInt,
  escapeRegex,
  toNumber,
  toObjectId,
} from "../../utils/helpers.js"
import { productCard, productDetail, reviewDto } from "../../utils/serializers.js"

export const SORT_OPTIONS = {
  newest: { createdAt: -1, _id: -1 },
  "price-low": { finalPrice: 1, _id: 1 },
  "price-high": { finalPrice: -1, _id: 1 },
  "best-selling": { totalSales: -1, averageRating: -1, _id: 1 },
  "top-rated": { averageRating: -1, totalReviews: -1, _id: 1 },
}

const PUBLIC_STATUS = { status: "approved" }

const PUBLIC_LOOKUP_STAGES = [
  {
    $lookup: {
      from: COLLECTIONS.categories,
      localField: "categoryId",
      foreignField: "_id",
      as: "categoryDoc",
    },
  },
  { $unwind: { path: "$categoryDoc", preserveNullAndEmptyArrays: true } },
  {
    $lookup: {
      from: COLLECTIONS.users,
      localField: "sellerId",
      foreignField: "_id",
      as: "sellerDoc",
      pipeline: [{ $project: { name: 1, storeName: 1, profileImage: 1, image: 1 } }],
    },
  },
  { $unwind: { path: "$sellerDoc", preserveNullAndEmptyArrays: true } },
]

const PROJECT_STAGE = {
  $project: {
    name: 1, slug: 1, shortDescription: 1, thumbnail: 1, categoryId: 1, sellerId: 1,
    regularPrice: 1, discountPrice: 1, finalPrice: 1, tags: 1, fileType: 1, fileSize: 1,
    status: 1, totalSales: 1, averageRating: 1, totalReviews: 1, isFeatured: 1,
    createdAt: 1, updatedAt: 1, categoryDoc: 1, sellerDoc: 1,
  },
}

export async function resolveCategoryFilter(value) {
  const text = String(value ?? "").trim()
  if (!text) return undefined
  const categories = col(COLLECTIONS.categories)
  const id = toObjectId(text)
  const or = [{ slug: text.toLowerCase() }, { name: { $regex: `^${escapeRegex(text)}$`, $options: "i" } }]
  if (id) or.push({ _id: id })
  return categories.findOne({ $or: or }, { projection: { _id: 1 } })
}

export function parseProductFilters(query = {}) {
  const filters = {
    search: String(query.search ?? "").trim().slice(0, 120),
    category: String(query.category ?? "").trim().slice(0, 80),
    minPrice: query.minPrice === undefined || query.minPrice === "" ? null : Number(query.minPrice),
    maxPrice: query.maxPrice === undefined || query.maxPrice === "" ? null : Number(query.maxPrice),
    minRating: query.minRating === undefined || query.minRating === "" ? null : Number(query.minRating),
    fileType: String(query.fileType ?? "").trim().slice(0, 20),
    sort: String(query.sort ?? "newest").trim(),
  }
  if (filters.minPrice != null && (!Number.isFinite(filters.minPrice) || filters.minPrice < 0)) {
    throw new AppError(422, "Minimum price must be a positive number.", "VALIDATION_ERROR")
  }
  if (filters.maxPrice != null && (!Number.isFinite(filters.maxPrice) || filters.maxPrice < 0)) {
    throw new AppError(422, "Maximum price must be a positive number.", "VALIDATION_ERROR")
  }
  if (filters.minPrice != null && filters.maxPrice != null && filters.minPrice > filters.maxPrice) {
    throw new AppError(422, "Minimum price cannot be greater than maximum price.", "VALIDATION_ERROR")
  }
  if (filters.minRating != null && (!Number.isFinite(filters.minRating) || filters.minRating < 0 || filters.minRating > 5)) {
    throw new AppError(422, "Minimum rating must be between 0 and 5.", "VALIDATION_ERROR")
  }
  if (!SORT_OPTIONS[filters.sort]) filters.sort = "newest"
  return filters
}

export async function listPublicProducts(query = {}) {
  const filters = parseProductFilters(query)
  const page = clampInt(query.page, { min: 1, max: 10000, fallback: 1 })
  const limit = clampInt(query.limit, { min: 1, max: 48, fallback: 12 })

  const match = { ...PUBLIC_STATUS }
  const and = []

  if (filters.category) {
    const category = await resolveCategoryFilter(filters.category)
    if (!category) {
      return {
        products: [],
        pagination: buildPagination({ page: 1, limit, total: 0 }),
        filters: { ...filters, page: 1, limit },
      }
    }
    match.categoryId = category._id
  }
  if (filters.fileType) match.fileType = filters.fileType
  if (filters.minRating != null) match.averageRating = { $gte: filters.minRating }
  if (filters.minPrice != null || filters.maxPrice != null) {
    const range = {}
    if (filters.minPrice != null) range.$gte = filters.minPrice
    if (filters.maxPrice != null) range.$lte = filters.maxPrice
    match.finalPrice = range
  }

  // Each search term must match at least one searchable field (AND of ORs).
  const terms = filters.search.split(/\s+/).map((t) => t.trim()).filter(Boolean).slice(0, 8)
  for (const term of terms) {
    const rx = { $regex: escapeRegex(term), $options: "i" }
    and.push({
      $or: [
        { name: rx },
        { shortDescription: rx },
        { description: rx },
        { tags: rx },
        { fileType: rx },
        { "categoryDoc.name": rx },
        { "sellerDoc.storeName": rx },
        { "sellerDoc.name": rx },
      ],
    })
  }
  if (and.length) match.$and = and

  const sort = SORT_OPTIONS[filters.sort] ?? SORT_OPTIONS.newest
  const collection = col(COLLECTIONS.products)

  const pipeline = [
    { $match: PUBLIC_STATUS },
    ...PUBLIC_LOOKUP_STAGES,
    { $match: match },
    {
      $facet: {
        items: [{ $sort: sort }, { $skip: (page - 1) * limit }, { $limit: limit }, PROJECT_STAGE],
        total: [{ $count: "count" }],
      },
    },
  ]

  const [result] = await collection.aggregate(pipeline).toArray()
  const total = result?.total?.[0]?.count ?? 0
  const totalPages = Math.max(1, Math.ceil(total / limit))
  const safePage = Math.min(page, totalPages)

  // Re-run only when the requested page was beyond the last page.
  if (safePage !== page && total > 0) {
    return listPublicProducts({ ...query, page: safePage, limit })
  }

  return {
    products: (result?.items ?? []).map(productCard),
    pagination: buildPagination({ page: safePage, limit, total }),
    filters: { ...filters, page: safePage, limit },
  }
}

export async function listFeaturedProducts(limit = 6) {
  const docs = await col(COLLECTIONS.products)
    .aggregate([
      { $match: { status: "approved", isFeatured: true } },
      { $sort: { createdAt: -1 } },
      { $limit: limit },
      ...PUBLIC_LOOKUP_STAGES,
      PROJECT_STAGE,
    ])
    .toArray()

  // If fewer than `limit` products are explicitly featured, top up with the
  // newest approved products so the homepage always shows up to six real items.
  if (docs.length >= limit) return docs.map(productCard)

  const excluded = docs.map((doc) => doc._id)
  const extra = await col(COLLECTIONS.products)
    .aggregate([
      { $match: { status: "approved", ...(excluded.length ? { _id: { $nin: excluded } } : {}) } },
      { $sort: { totalSales: -1, createdAt: -1, _id: -1 } },
      { $limit: limit - docs.length },
      ...PUBLIC_LOOKUP_STAGES,
      PROJECT_STAGE,
    ])
    .toArray()
  return [...docs, ...extra].map(productCard)
}

export async function listTrendingProducts(limit = 8) {
  const docs = await col(COLLECTIONS.products)
    .aggregate([
      { $match: { status: "approved" } },
      { $sort: { totalSales: -1, averageRating: -1, createdAt: -1, _id: -1 } },
      { $limit: limit },
      ...PUBLIC_LOOKUP_STAGES,
      PROJECT_STAGE,
    ])
    .toArray()
  return docs.map(productCard)
}

export async function listRecentProducts(limit = 8) {
  const docs = await col(COLLECTIONS.products)
    .aggregate([
      { $match: { status: "approved" } },
      { $sort: { createdAt: -1, _id: -1 } },
      { $limit: limit },
      ...PUBLIC_LOOKUP_STAGES,
      PROJECT_STAGE,
    ])
    .toArray()
  return docs.map(productCard)
}

export async function listCategories({ withCounts = false } = {}) {
  const categories = await col(COLLECTIONS.categories)
    .find({ isActive: true })
    .sort({ name: 1 })
    .toArray()

  if (!withCounts) {
    return categories.map((doc) => ({
      id: String(doc._id), name: doc.name, slug: doc.slug, description: doc.description ?? "",
      image: doc.image ?? "", isActive: doc.isActive !== false, productCount: 0,
      createdAt: doc.createdAt,
    }))
  }

  const counts = await col(COLLECTIONS.products)
    .aggregate([
      { $match: PUBLIC_STATUS },
      { $group: { _id: "$categoryId", count: { $sum: 1 } } },
    ])
    .toArray()
  const map = new Map(counts.map((row) => [String(row._id), row.count]))
  return categories.map((doc) => ({
    id: String(doc._id), name: doc.name, slug: doc.slug, description: doc.description ?? "",
    image: doc.image ?? "", isActive: doc.isActive !== false,
    productCount: map.get(String(doc._id)) ?? 0, createdAt: doc.createdAt,
  }))
}

export async function listProductFacets() {
  const [categories, fileTypeRows] = await Promise.all([
    listCategories({ withCounts: true }),
    col(COLLECTIONS.products)
      .aggregate([
        { $match: PUBLIC_STATUS },
        { $group: { _id: "$fileType", count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
      ])
      .toArray(),
  ])
  return {
    categories: categories.filter((category) => category.productCount > 0),
    fileTypes: fileTypeRows
      .filter((row) => row._id)
      .map((row) => ({ value: row._id, count: row.count })),
    priceRange: await getApprovedPriceRange(),
  }
}

export async function getApprovedPriceRange() {
  const [row] = await col(COLLECTIONS.products)
    .aggregate([
      { $match: PUBLIC_STATUS },
      { $group: { _id: null, min: { $min: "$finalPrice" }, max: { $max: "$finalPrice" } } },
    ])
    .toArray()
  return { min: toNumber(row?.min, 0), max: toNumber(row?.max, 0) }
}

export async function getPublicProduct(idOrSlug, viewer = null) {
  const text = String(idOrSlug ?? "").trim()
  if (!text) return null
  const id = toObjectId(text)
  const or = [{ slug: text }]
  if (id) or.push({ _id: id })

  const docs = await col(COLLECTIONS.products)
    .aggregate([
      { $match: { ...PUBLIC_STATUS, $or: or } },
      { $limit: 1 },
      ...PUBLIC_LOOKUP_STAGES,
      {
        $project: {
          ...PROJECT_STAGE.$project,
          description: 1, previewImages: 1, digitalFileKey: 0,
        },
      },
    ])
    .toArray()
  const doc = docs[0]
  if (!doc) return null

  const reviewDocs = await col(COLLECTIONS.reviews)
    .aggregate([
      { $match: { productId: doc._id } },
      { $sort: { createdAt: -1 } },
      { $limit: 6 },
      {
        $lookup: {
          from: COLLECTIONS.users, localField: "buyerId", foreignField: "_id", as: "buyerDoc",
          pipeline: [{ $project: { name: 1, profileImage: 1, image: 1 } }],
        },
      },
      { $unwind: { path: "$buyerDoc", preserveNullAndEmptyArrays: true } },
    ])
    .toArray()

  let isWishlisted = false
  let purchased = false
  if (viewer) {
    const viewerId = toObjectId(viewer._id)
    isWishlisted = (viewer.wishlist ?? []).some((value) => String(value) === String(doc._id))
    if (viewerId) {
      purchased = Boolean(
        await col(COLLECTIONS.orders).findOne(
          {
            buyerId: viewerId,
            paymentStatus: "paid",
            orderStatus: "completed",
            "items.productId": doc._id,
          },
          { projection: { _id: 1 } }
        )
      )
    }
  }
  const relatedDocs = doc.categoryId
    ? await col(COLLECTIONS.products)
        .aggregate([
          { $match: { status: "approved", categoryId: doc.categoryId, _id: { $ne: doc._id } } },
          { $sort: { totalSales: -1, createdAt: -1 } },
          { $limit: 4 },
          ...PUBLIC_LOOKUP_STAGES,
          PROJECT_STAGE,
        ])
        .toArray()
    : []

  return productDetail(doc, {
    reviews: reviewDocs.map(reviewDto),
    related: relatedDocs.map(productCard),
    isWishlisted,
    purchased,
  })
}

export async function listProductReviews(idOrSlug, query = {}) {
  const text = String(idOrSlug ?? "").trim()
  const id = toObjectId(text)
  const or = [{ slug: text }]
  if (id) or.push({ _id: id })
  const product = await col(COLLECTIONS.products).findOne(
    { ...PUBLIC_STATUS, $or: or },
    { projection: { _id: 1 } }
  )
  if (!product) throw new AppError(404, "Product not found.", "NOT_FOUND")

  const page = clampInt(query.page, { min: 1, max: 1000, fallback: 1 })
  const limit = clampInt(query.limit, { min: 1, max: 50, fallback: 10 })
  const collection = col(COLLECTIONS.reviews)
  const [total, docs] = await Promise.all([
    collection.countDocuments({ productId: product._id }),
    collection
      .aggregate([
        { $match: { productId: product._id } },
        { $sort: { createdAt: -1, _id: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        {
          $lookup: {
            from: COLLECTIONS.users, localField: "buyerId", foreignField: "_id", as: "buyerDoc",
            pipeline: [{ $project: { name: 1, profileImage: 1, image: 1 } }],
          },
        },
        { $unwind: { path: "$buyerDoc", preserveNullAndEmptyArrays: true } },
      ])
      .toArray(),
  ])
  return { reviews: docs.map(reviewDto), pagination: buildPagination({ page, limit, total }) }
}

export { PUBLIC_STATUS, PUBLIC_LOOKUP_STAGES, PROJECT_STAGE, ObjectId }
