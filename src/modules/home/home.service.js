// Homepage payload: every section is assembled from real MongoDB data.
import { COLLECTIONS, col } from "../../config/db.js"
import { getFeaturedCreators } from "../analytics/analytics.service.js"
import {
  listCategories,
  listFeaturedProducts,
  listRecentProducts,
  listTrendingProducts,
} from "../products/product.service.js"

async function getHomeStats() {
  const [productRows, userRows, orderRows, reviewRows] = await Promise.all([
    col(COLLECTIONS.products).aggregate([
      { $match: { status: "approved" } },
      { $group: { _id: null, products: { $sum: 1 }, sales: { $sum: "$totalSales" } } },
    ]).toArray(),
    col(COLLECTIONS.users).aggregate([
      { $match: { isBlocked: { $ne: true } } },
      {
        $group: {
          _id: null,
          creators: { $sum: { $cond: [{ $eq: ["$role", "seller"] }, 1, 0] } },
          members: { $sum: 1 },
        },
      },
    ]).toArray(),
    col(COLLECTIONS.orders).aggregate([
      { $match: { paymentStatus: "paid", orderStatus: "completed" } },
      { $group: { _id: null, orders: { $sum: 1 } } },
    ]).toArray(),
    col(COLLECTIONS.reviews).countDocuments({}),
  ])
  return {
    products: productRows[0]?.products ?? 0,
    sales: productRows[0]?.sales ?? 0,
    creators: userRows[0]?.creators ?? 0,
    members: userRows[0]?.members ?? 0,
    orders: orderRows[0]?.orders ?? 0,
    reviews: reviewRows,
  }
}

// Only genuine reviews rated 4+ from real buyers are highlighted on the home page.
async function getFeaturedReviews(limit = 6) {
  const docs = await col(COLLECTIONS.reviews)
    .aggregate([
      { $match: { rating: { $gte: 4 }, comment: { $type: "string", $ne: "" } } },
      { $sort: { rating: -1, createdAt: -1, _id: -1 } },
      { $limit: limit },
      {
        $lookup: {
          from: COLLECTIONS.users, localField: "buyerId", foreignField: "_id", as: "buyerDoc",
          pipeline: [{ $project: { name: 1, profileImage: 1, image: 1 } }],
        },
      },
      { $unwind: { path: "$buyerDoc", preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: COLLECTIONS.products, localField: "productId", foreignField: "_id", as: "productDoc",
          pipeline: [{ $project: { name: 1, slug: 1, thumbnail: 1 } }],
        },
      },
      { $unwind: { path: "$productDoc", preserveNullAndEmptyArrays: true } },
    ])
    .toArray()
  return docs.map((doc) => ({
    id: String(doc._id),
    rating: doc.rating,
    comment: doc.comment,
    createdAt: doc.createdAt,
    buyer: {
      id: doc.buyerDoc?._id ? String(doc.buyerDoc._id) : String(doc.buyerId ?? ""),
      name: doc.buyerDoc?.name ?? "PixelMart buyer",
      profileImage: doc.buyerDoc?.profileImage || doc.buyerDoc?.image || "",
    },
    product: doc.productDoc
      ? {
          id: String(doc.productDoc._id),
          name: doc.productDoc.name ?? "",
          slug: doc.productDoc.slug ?? "",
          thumbnail: doc.productDoc.thumbnail ?? "",
        }
      : null,
  }))
}

export async function getHomePayload() {
  const [
    featured,
    trending,
    recent,
    bestSelling,
    creators,
    reviews,
    categories,
    stats,
  ] = await Promise.all([
    listFeaturedProducts(6),
    listTrendingProducts(8),
    listRecentProducts(8),
    col(COLLECTIONS.products)
      .aggregate([
        { $match: { status: "approved" } },
        { $sort: { totalSales: -1, averageRating: -1, _id: 1 } },
        { $limit: 6 },
        {
          $lookup: {
            from: COLLECTIONS.categories, localField: "categoryId", foreignField: "_id", as: "categoryDoc",
          },
        },
        { $unwind: { path: "$categoryDoc", preserveNullAndEmptyArrays: true } },
        {
          $lookup: {
            from: COLLECTIONS.users, localField: "sellerId", foreignField: "_id", as: "sellerDoc",
            pipeline: [{ $project: { name: 1, storeName: 1, profileImage: 1, image: 1 } }],
          },
        },
        { $unwind: { path: "$sellerDoc", preserveNullAndEmptyArrays: true } },
      ])
      .toArray()
      .then((docs) => docs.map((doc) => doc)),
    getFeaturedCreators(4),
    getFeaturedReviews(6),
    listCategories({ withCounts: true }),
    getHomeStats(),
  ])

  // Normalise best sellers through the same product card serializer.
  const { productCard } = await import("../../utils/serializers.js")
  return {
    featured,
    trending,
    recent,
    bestSelling: bestSelling.map(productCard),
    creators,
    reviews,
    categories: categories.filter((category) => category.productCount > 0),
    stats,
    generatedAt: new Date().toISOString(),
  }
}
