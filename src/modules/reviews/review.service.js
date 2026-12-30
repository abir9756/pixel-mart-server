// Product reviews: verified buyers only, one review per buyer per product.
import { COLLECTIONS, col } from "../../config/db.js"
import { AppError } from "../../utils/AppError.js"
import {
  buildPagination,
  clampInt,
  escapeRegex,
  round2,
  toNumber,
  toObjectId,
} from "../../utils/helpers.js"
import { reviewDto } from "../../utils/serializers.js"
import { pushNotification } from "../../services/notifications.js"

const BUYER_LOOKUP = {
  $lookup: {
    from: COLLECTIONS.users,
    localField: "buyerId",
    foreignField: "_id",
    as: "buyerDoc",
    pipeline: [{ $project: { name: 1, profileImage: 1, image: 1 } }],
  },
}
const PRODUCT_LOOKUP = {
  $lookup: {
    from: COLLECTIONS.products,
    localField: "productId",
    foreignField: "_id",
    as: "productDoc",
    pipeline: [{ $project: { name: 1, slug: 1, thumbnail: 1 } }],
  },
}

export async function recomputeProductRating(productId) {
  const pid = toObjectId(productId)
  if (!pid) return
  const [row] = await col(COLLECTIONS.reviews)
    .aggregate([
      { $match: { productId: pid } },
      { $group: { _id: null, totalReviews: { $sum: 1 }, averageRating: { $avg: "$rating" } } },
    ])
    .toArray()
  await col(COLLECTIONS.products).updateOne(
    { _id: pid },
    {
      $set: {
        totalReviews: row?.totalReviews ?? 0,
        averageRating: row ? Math.round((row.averageRating ?? 0) * 10) / 10 : 0,
        updatedAt: new Date(),
      },
    }
  )
}

// Completed paid orders containing this product for this buyer.
async function findVerifiedPurchase(buyerId, productId) {
  return col(COLLECTIONS.orders).findOne(
    {
      buyerId,
      paymentStatus: "paid",
      orderStatus: "completed",
      "items.productId": productId,
    },
    { sort: { paidAt: -1, createdAt: -1 } }
  )
}

async function loadReviewDto(reviewId) {
  const [doc] = await col(COLLECTIONS.reviews)
    .aggregate([
      { $match: { _id: reviewId } },
      BUYER_LOOKUP,
      { $unwind: { path: "$buyerDoc", preserveNullAndEmptyArrays: true } },
      PRODUCT_LOOKUP,
      { $unwind: { path: "$productDoc", preserveNullAndEmptyArrays: true } },
    ])
    .toArray()
  return doc ? reviewDto({ ...doc, buyer: doc.buyerDoc, product: doc.productDoc }) : null
}

export async function listBuyerReviews(userId) {
  const buyerId = toObjectId(userId)
  const docs = await col(COLLECTIONS.reviews)
    .aggregate([
      { $match: { buyerId } },
      { $sort: { createdAt: -1, _id: -1 } },
      BUYER_LOOKUP,
      { $unwind: { path: "$buyerDoc", preserveNullAndEmptyArrays: true } },
      PRODUCT_LOOKUP,
      { $unwind: { path: "$productDoc", preserveNullAndEmptyArrays: true } },
    ])
    .toArray()
  return { reviews: docs.map((doc) => reviewDto({ ...doc, buyer: doc.buyerDoc, product: doc.productDoc })) }
}

// Products the buyer has purchased (completed + paid) and not yet reviewed.
export async function listEligibleReviews(userId) {
  const buyerId = toObjectId(userId)
  const rows = await col(COLLECTIONS.orders)
    .aggregate([
      { $match: { buyerId, paymentStatus: "paid", orderStatus: "completed" } },
      { $sort: { paidAt: -1, createdAt: -1 } },
      { $unwind: "$items" },
      {
        $lookup: {
          from: COLLECTIONS.products,
          localField: "items.productId",
          foreignField: "_id",
          as: "productDoc",
          pipeline: [{ $project: { name: 1, slug: 1, thumbnail: 1, sellerId: 1, status: 1 } }],
        },
      },
      { $unwind: { path: "$productDoc", preserveNullAndEmptyArrays: true } },
      // A seller can never review their own product.
      { $match: { "productDoc.sellerId": { $ne: buyerId } } },
      {
        $lookup: {
          from: COLLECTIONS.reviews,
          let: { productId: "$items.productId" },
          pipeline: [
            { $match: { $expr: { $and: [{ $eq: ["$productId", "$$productId"] }, { $eq: ["$buyerId", buyerId] }] } } },
            { $project: { _id: 1 } },
          ],
          as: "existingReview",
        },
      },
      { $match: { existingReview: { $size: 0 } } },
      {
        $project: {
          productId: "$items.productId",
          productName: { $ifNull: ["$productDoc.name", "$items.productName"] },
          productSlug: { $ifNull: ["$productDoc.slug", "$items.productSlug"] },
          productThumbnail: { $ifNull: ["$productDoc.thumbnail", "$items.productThumbnail"] },
          orderId: "$_id",
          orderNumber: 1,
          purchasedAt: { $ifNull: ["$paidAt", "$createdAt"] },
        },
      },
      { $sort: { purchasedAt: -1 } },
    ])
    .toArray()

  const seen = new Set()
  const eligible = []
  for (const row of rows) {
    const key = String(row.productId)
    if (seen.has(key)) continue
    seen.add(key)
    eligible.push({
      productId: key,
      productName: row.productName ?? "",
      productSlug: row.productSlug ?? "",
      productThumbnail: row.productThumbnail ?? "",
      orderId: String(row.orderId),
      orderNumber: row.orderNumber ?? "",
      purchasedAt: row.purchasedAt ? new Date(row.purchasedAt).toISOString() : null,
    })
  }
  return { eligible }
}

export async function createReview(user, payload) {
  const buyerId = toObjectId(user._id)
  const productId = toObjectId(payload.productId)
  if (!productId) throw new AppError(422, "Invalid product.", "VALIDATION_ERROR")

  const product = await col(COLLECTIONS.products).findOne({ _id: productId })
  if (!product) throw new AppError(404, "Product not found.", "NOT_FOUND")
  if (String(product.sellerId) === String(buyerId)) {
    throw new AppError(403, "Sellers cannot review their own products.", "OWN_PRODUCT_REVIEW")
  }

  const order = await findVerifiedPurchase(buyerId, productId)
  if (!order) {
    throw new AppError(403, "Only verified purchasers can review this product.", "NOT_VERIFIED_PURCHASER")
  }

  const existing = await col(COLLECTIONS.reviews).findOne({ productId, buyerId })
  if (existing) {
    throw new AppError(409, "You have already reviewed this product. You can edit your existing review instead.", "ALREADY_REVIEWED")
  }

  const now = new Date()
  const doc = {
    productId,
    buyerId,
    orderId: order._id,
    rating: payload.rating,
    comment: payload.comment,
    createdAt: now,
    updatedAt: now,
  }
  let reviewId
  try {
    const result = await col(COLLECTIONS.reviews).insertOne(doc)
    reviewId = result.insertedId
  } catch (error) {
    if (error?.code === 11000) {
      throw new AppError(409, "You have already reviewed this product.", "ALREADY_REVIEWED")
    }
    throw error
  }
  await recomputeProductRating(productId)
  return loadReviewDto(reviewId)
}

async function getOwnedReview(userId, reviewId) {
  const buyerId = toObjectId(userId)
  const _id = toObjectId(reviewId)
  if (!_id) throw new AppError(400, "Invalid review id.", "INVALID_ID")
  const review = await col(COLLECTIONS.reviews).findOne({ _id, buyerId })
  if (!review) throw new AppError(404, "Review not found.", "NOT_FOUND")
  return review
}

export async function updateReview(userId, reviewId, payload) {
  const review = await getOwnedReview(userId, reviewId)
  const update = { updatedAt: new Date() }
  if (payload.rating !== undefined) update.rating = payload.rating
  if (payload.comment !== undefined) update.comment = payload.comment
  await col(COLLECTIONS.reviews).updateOne({ _id: review._id, buyerId: review.buyerId }, { $set: update })
  await recomputeProductRating(review.productId)
  return loadReviewDto(review._id)
}

export async function deleteReview(userId, reviewId) {
  const review = await getOwnedReview(userId, reviewId)
  await col(COLLECTIONS.reviews).deleteOne({ _id: review._id, buyerId: review.buyerId })
  await recomputeProductRating(review.productId)
  return { id: String(review._id) }
}

// ------------------------------- Admin --------------------------------------
export async function listAdminReviews(query = {}) {
  const page = clampInt(query.page, { min: 1, max: 10000, fallback: 1 })
  const limit = clampInt(query.limit, { min: 1, max: 50, fallback: 10 })

  const pipeline = [
    { $sort: { createdAt: -1, _id: -1 } },
    BUYER_LOOKUP,
    { $unwind: { path: "$buyerDoc", preserveNullAndEmptyArrays: true } },
    PRODUCT_LOOKUP,
    { $unwind: { path: "$productDoc", preserveNullAndEmptyArrays: true } },
  ]
  const match = {}
  if (query.rating) {
    const rating = Number(query.rating)
    if (Number.isInteger(rating) && rating >= 1 && rating <= 5) match.rating = rating
  }
  if (query.productId) {
    const productId = toObjectId(query.productId)
    if (productId) match.productId = productId
  }
  const search = String(query.search ?? "").trim().slice(0, 120)
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" }
    match.$or = [{ comment: rx }, { "buyerDoc.name": rx }, { "productDoc.name": rx }]
  }
  if (Object.keys(match).length) pipeline.push({ $match: match })

  const collection = col(COLLECTIONS.reviews)
  const [rows] = await collection
    .aggregate([...pipeline, { $facet: { items: [{ $skip: (page - 1) * limit }, { $limit: limit }], total: [{ $count: "count" }] } }])
    .toArray()
  const total = rows?.total?.[0]?.count ?? 0

  return {
    reviews: (rows?.items ?? []).map((doc) => reviewDto({ ...doc, buyer: doc.buyerDoc, product: doc.productDoc })),
    pagination: buildPagination({ page, limit, total }),
  }
}

export async function adminDeleteReview(reviewId, reason) {
  const _id = toObjectId(reviewId)
  if (!_id) throw new AppError(400, "Invalid review id.", "INVALID_ID")
  const text = String(reason ?? "").trim()
  if (text.length < 3) throw new AppError(422, "A moderation reason is required.", "VALIDATION_ERROR")
  const review = await col(COLLECTIONS.reviews).findOneAndDelete({ _id })
  if (!review) throw new AppError(404, "Review not found.", "NOT_FOUND")
  await recomputeProductRating(review.productId)
  await pushNotification(review.buyerId, {
    type: "review",
    title: "Review removed by moderation",
    message: `A review you posted was removed. Reason: ${text}`,
    link: "/dashboard/buyer/reviews",
  })
  return { id: String(_id), productId: String(review.productId) }
}

export { round2, toNumber }
