// MongoDB aggregation pipelines that power every dashboard statistic.
// No dashboard number is computed in the browser or hardcoded.
import { COLLECTIONS, col } from "../../config/db.js"
import { env } from "../../config/env.js"
import {
  firstDayMonthsAgo,
  lastMonths,
  round2,
  toIso,
  toNumber,
  toObjectId,
} from "../../utils/helpers.js"
import { orderDto, productCard, publicCreator } from "../../utils/serializers.js"
import { PROJECT_STAGE, PUBLIC_LOOKUP_STAGES } from "../products/product.service.js"

const PAID_COMPLETED = { paymentStatus: "paid", orderStatus: "completed" }
const MONTH_FORMAT = "%Y-%m"

function monthRange(count = 6) {
  const months = lastMonths(count)
  return { months, since: firstDayMonthsAgo(count) }
}

// ================================ ADMIN =====================================
export async function getAdminOverview() {
  const orders = col(COLLECTIONS.orders)
  const users = col(COLLECTIONS.users)
  const products = col(COLLECTIONS.products)
  const { months, since } = monthRange(6)

  const [userRows, productRows, orderRows, monthlyRows, registrationRows, categoryRows, pendingSellerApps, recentOrderDocs] =
    await Promise.all([
      users.aggregate([
        {
          $group: {
            _id: { role: { $ifNull: ["$role", "buyer"] }, blocked: { $ifNull: ["$isBlocked", false] } },
            count: { $sum: 1 },
          },
        },
      ]).toArray(),
      products.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
      orders.aggregate([
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            paidOrders: { $sum: { $cond: [{ $and: [{ $eq: ["$paymentStatus", "paid"] }, { $eq: ["$orderStatus", "completed"] }] }, 1, 0] } },
            verifiedRevenue: { $sum: { $cond: [{ $and: [{ $eq: ["$paymentStatus", "paid"] }, { $eq: ["$orderStatus", "completed"] }] }, "$finalAmount", 0] } },
            platformCommission: {
              $sum: {
                $cond: [
                  { $and: [{ $eq: ["$paymentStatus", "paid"] }, { $eq: ["$orderStatus", "completed"] }] },
                  { $sum: "$items.commission" },
                  0,
                ],
              },
            },
            sellerEarnings: {
              $sum: {
                $cond: [
                  { $and: [{ $eq: ["$paymentStatus", "paid"] }, { $eq: ["$orderStatus", "completed"] }] },
                  { $sum: "$items.sellerEarnings" },
                  0,
                ],
              },
            },
            unitsSold: {
              $sum: {
                $cond: [
                  { $and: [{ $eq: ["$paymentStatus", "paid"] }, { $eq: ["$orderStatus", "completed"] }] },
                  { $sum: "$items.quantity" },
                  0,
                ],
              },
            },
          },
        },
      ]).toArray(),
      orders.aggregate([
        { $match: { ...PAID_COMPLETED, $or: [{ paidAt: { $gte: since } }, { paidAt: null, createdAt: { $gte: since } }] } },
        {
          $group: {
            _id: { $dateToString: { format: MONTH_FORMAT, date: { $ifNull: ["$paidAt", "$createdAt"] } } },
            sales: { $sum: { $sum: "$items.quantity" } },
            orders: { $sum: 1 },
            revenue: { $sum: "$finalAmount" },
            commission: { $sum: { $sum: "$items.commission" } },
          },
        },
      ]).toArray(),
      users.aggregate([
        { $match: { createdAt: { $gte: since } } },
        {
          $group: {
            _id: { $dateToString: { format: MONTH_FORMAT, date: "$createdAt" } },
            users: { $sum: 1 },
            buyers: { $sum: { $cond: [{ $eq: ["$role", "buyer"] }, 1, 0] } },
            sellers: { $sum: { $cond: [{ $eq: ["$role", "seller"] }, 1, 0] } },
          },
        },
      ]).toArray(),
      products.aggregate([
        {
          $group: {
            _id: "$categoryId",
            total: { $sum: 1 },
            approved: { $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] } },
            sales: { $sum: "$totalSales" },
          },
        },
        {
          $lookup: {
            from: COLLECTIONS.categories,
            localField: "_id",
            foreignField: "_id",
            as: "categoryDoc",
          },
        },
        { $unwind: { path: "$categoryDoc", preserveNullAndEmptyArrays: true } },
        { $sort: { total: -1, "categoryDoc.name": 1 } },
      ]).toArray(),
      users.countDocuments({ "sellerApplication.status": "pending" }),
      orders
        .aggregate([
          { $sort: { createdAt: -1, _id: -1 } },
          { $limit: 5 },
          {
            $lookup: {
              from: COLLECTIONS.users,
              localField: "buyerId",
              foreignField: "_id",
              as: "buyerDoc",
              pipeline: [{ $project: { name: 1, email: 1, profileImage: 1, image: 1 } }],
            },
          },
          { $unwind: { path: "$buyerDoc", preserveNullAndEmptyArrays: true } },
        ])
        .toArray(),
    ])

  const userTotals = { users: 0, buyers: 0, sellers: 0, admins: 0, blockedUsers: 0, activeUsers: 0 }
  for (const row of userRows) {
    userTotals.users += row.count
    if (row._id.role === "admin") userTotals.admins += row.count
    else if (row._id.role === "seller") userTotals.sellers += row.count
    else userTotals.buyers += row.count
    if (row._id.blocked) userTotals.blockedUsers += row.count
  }
  userTotals.activeUsers = userTotals.users - userTotals.blockedUsers

  const productStatus = { pending: 0, approved: 0, rejected: 0, archived: 0, total: 0 }
  for (const row of productRows) {
    productStatus[row._id] = row.count
    productStatus.total += row.count
  }

  const orderTotals = orderRows[0] ?? {}
  const orderStats = {
    totalOrders: orderTotals.totalOrders ?? 0,
    paidOrders: orderTotals.paidOrders ?? 0,
    verifiedRevenue: round2(orderTotals.verifiedRevenue ?? 0),
    platformCommission: round2(orderTotals.platformCommission ?? 0),
    sellerEarnings: round2(orderTotals.sellerEarnings ?? 0),
    unitsSold: orderTotals.unitsSold ?? 0,
    averageOrderValue: orderTotals.paidOrders
      ? round2((orderTotals.verifiedRevenue ?? 0) / orderTotals.paidOrders)
      : 0,
  }

  const monthlyMap = new Map(monthlyRows.map((row) => [row._id, row]))
  const monthly = months.map((month) => {
    const row = monthlyMap.get(month.key)
    return {
      key: month.key,
      label: month.label,
      sales: row?.sales ?? 0,
      orders: row?.orders ?? 0,
      revenue: round2(row?.revenue ?? 0),
      commission: round2(row?.commission ?? 0),
    }
  })

  const registrationMap = new Map(registrationRows.map((row) => [row._id, row]))
  const registrations = months.map((month) => {
    const row = registrationMap.get(month.key)
    return {
      key: month.key,
      label: month.label,
      users: row?.users ?? 0,
      buyers: row?.buyers ?? 0,
      sellers: row?.sellers ?? 0,
    }
  })

  const totalCategorized = categoryRows.reduce((sum, row) => sum + row.total, 0) || 1
  const categoryDistribution = categoryRows.map((row) => ({
    id: row._id ? String(row._id) : "uncategorized",
    name: row.categoryDoc?.name ?? "Uncategorized",
    total: row.total,
    approved: row.approved,
    sales: row.sales ?? 0,
    percentage: Math.round((row.total / totalCategorized) * 100),
  }))

  return {
    totals: {
      ...userTotals,
      products: productStatus.total,
      pendingProducts: productStatus.pending,
      pendingSellerApplications: pendingSellerApps,
      pendingApprovals: productStatus.pending + pendingSellerApps,
      ...orderStats,
    },
    productStatus,
    monthly,
    registrations,
    categoryDistribution,
    recentOrders: recentOrderDocs.map(orderDto),
    generatedAt: new Date().toISOString(),
  }
}

// ================================ SELLER ====================================
async function getSellerMonthlyStats(sellerId) {
  const ownerId = toObjectId(sellerId)
  const { months, since } = monthRange(6)
  const rows = await col(COLLECTIONS.orders)
    .aggregate([
      { $match: { ...PAID_COMPLETED, $or: [{ paidAt: { $gte: since } }, { paidAt: null, createdAt: { $gte: since } }] } },
      { $unwind: "$items" },
      { $match: { "items.sellerId": ownerId } },
      {
        $group: {
          _id: { $dateToString: { format: MONTH_FORMAT, date: { $ifNull: ["$paidAt", "$createdAt"] } } },
          sales: { $sum: { $ifNull: ["$items.quantity", 1] } },
          gross: { $sum: "$items.finalPrice" },
          commission: { $sum: "$items.commission" },
          earnings: { $sum: "$items.sellerEarnings" },
        },
      },
    ])
    .toArray()
  const map = new Map(rows.map((row) => [row._id, row]))
  return months.map((month) => {
    const row = map.get(month.key)
    return {
      key: month.key,
      label: month.label,
      sales: row?.sales ?? 0,
      gross: round2(row?.gross ?? 0),
      commission: round2(row?.commission ?? 0),
      earnings: round2(row?.earnings ?? 0),
    }
  })
}

export async function getSellerEarningsBreakdown(sellerId) {
  const monthly = await getSellerMonthlyStats(sellerId)
  return { monthly }
}

export async function getSellerOverview(sellerId) {
  const ownerId = toObjectId(sellerId)
  const productStats = await col(COLLECTIONS.products)
    .aggregate([
      { $match: { sellerId: ownerId } },
      {
        $group: {
          _id: null,
          totalProducts: { $sum: 1 },
          approved: { $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] } },
          pending: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
          rejected: { $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] } },
          archived: { $sum: { $cond: [{ $eq: ["$status", "archived"] }, 1, 0] } },
          totalSales: { $sum: "$totalSales" },
          averageRating: {
            $avg: { $cond: [{ $gt: ["$totalReviews", 0] }, "$averageRating", null] },
          },
          totalReviews: { $sum: "$totalReviews" },
        },
      },
    ])
    .toArray()

  const salesStats = await col(COLLECTIONS.orders)
    .aggregate([
      { $match: PAID_COMPLETED },
      { $unwind: "$items" },
      { $match: { "items.sellerId": ownerId } },
      {
        $group: {
          _id: null,
          unitsSold: { $sum: { $ifNull: ["$items.quantity", 1] } },
          grossRevenue: { $sum: "$items.finalPrice" },
          commission: { $sum: "$items.commission" },
          netEarnings: { $sum: "$items.sellerEarnings" },
          orders: { $addToSet: "$_id" },
        },
      },
    ])
    .toArray()

  const bestSellingDocs = await col(COLLECTIONS.products)
    .aggregate([
      { $match: { sellerId: ownerId, status: "approved" } },
      { $sort: { totalSales: -1, averageRating: -1, _id: 1 } },
      { $limit: 5 },
      ...PUBLIC_LOOKUP_STAGES,
      PROJECT_STAGE,
    ])
    .toArray()

  const recentSalesRows = await col(COLLECTIONS.orders)
    .aggregate([
      { $match: PAID_COMPLETED },
      { $unwind: "$items" },
      { $match: { "items.sellerId": ownerId } },
      { $sort: { paidAt: -1, createdAt: -1, _id: -1 } },
      { $limit: 5 },
      {
        $project: {
          orderId: "$_id", orderNumber: 1, paidAt: 1, createdAt: 1,
          productName: "$items.productName", productSlug: "$items.productSlug",
          productThumbnail: "$items.productThumbnail", quantity: { $ifNull: ["$items.quantity", 1] },
          grossSale: "$items.finalPrice", commission: "$items.commission", sellerEarnings: "$items.sellerEarnings",
        },
      },
    ])
    .toArray()

  const p = productStats[0] ?? {}
  const s = salesStats[0] ?? {}
  return {
    stats: {
      totalProducts: p.totalProducts ?? 0,
      approvedProducts: p.approved ?? 0,
      pendingProducts: p.pending ?? 0,
      rejectedProducts: p.rejected ?? 0,
      archivedProducts: p.archived ?? 0,
      totalSales: s.unitsSold ?? 0,
      unitsSold: s.unitsSold ?? 0,
      paidOrders: s.orders?.length ?? 0,
      grossRevenue: round2(s.grossRevenue ?? 0),
      platformCommission: round2(s.commission ?? 0),
      estimatedEarnings: round2(s.netEarnings ?? 0),
      averageRating: p.averageRating ? Math.round(p.averageRating * 10) / 10 : 0,
      totalReviews: p.totalReviews ?? 0,
      commissionRate: env.platformCommissionRate,
      sellerShareRate: env.sellerShareRate,
    },
    monthly: await getSellerMonthlyStats(ownerId),
    bestSelling: bestSellingDocs.map(productCard),
    recentSales: recentSalesRows.map((row) => ({
      orderId: String(row.orderId),
      orderNumber: row.orderNumber ?? "",
      productName: row.productName ?? "",
      productSlug: row.productSlug ?? "",
      productThumbnail: row.productThumbnail ?? "",
      quantity: Math.max(1, row.quantity ?? 1),
      grossSale: round2(row.grossSale),
      commission: round2(row.commission),
      sellerEarnings: round2(row.sellerEarnings),
      date: toIso(row.paidAt ?? row.createdAt),
    })),
    generatedAt: new Date().toISOString(),
  }
}

// ================================ BUYER =====================================
export async function getBuyerOverview(userId) {
  const buyerId = toObjectId(userId)
  const empty = {
    stats: {
      totalPurchases: 0,
      paidOrders: 0,
      totalSpent: 0,
      downloadableProducts: 0,
      downloadsRecorded: 0,
      totalReviews: 0,
      averageReviewRating: 0,
    },
    recentPurchases: [],
    recentDownloads: [],
    generatedAt: new Date().toISOString(),
  }
  if (!buyerId) return empty

  const [statsRows, reviewRows, purchaseRows, downloadRows] = await Promise.all([
    col(COLLECTIONS.orders)
      .aggregate([
        { $match: { buyerId } },
        {
          $group: {
            _id: null,
            paidOrders: {
              $sum: { $cond: [{ $and: [{ $eq: ["$paymentStatus", "paid"] }, { $in: ["$orderStatus", ["completed", "pending"]] }] }, 1, 0] },
            },
            completedOrders: {
              $sum: { $cond: [{ $and: [{ $eq: ["$paymentStatus", "paid"] }, { $eq: ["$orderStatus", "completed"] }] }, 1, 0] },
            },
            totalSpent: {
              $sum: { $cond: [{ $and: [{ $eq: ["$paymentStatus", "paid"] }, { $in: ["$orderStatus", ["completed", "pending"]] }] }, "$finalAmount", 0] },
            },
            totalPurchases: {
              $sum: {
                $cond: [
                  { $and: [{ $eq: ["$paymentStatus", "paid"] }, { $in: ["$orderStatus", ["completed", "pending"]] }] },
                  { $sum: "$items.quantity" },
                  0,
                ],
              },
            },
            downloadableProducts: {
              $addToSet: {
                $cond: [
                  { $and: [{ $eq: ["$paymentStatus", "paid"] }, { $eq: ["$orderStatus", "completed"] }] },
                  "$items.productId",
                  null,
                ],
              },
            },
            downloadsRecorded: {
              $sum: {
                $cond: [
                  { $and: [{ $eq: ["$paymentStatus", "paid"] }, { $eq: ["$orderStatus", "completed"] }] },
                  { $sum: { $cond: [{ $gt: [{ $ifNull: ["$items.downloadCount", 0] }, 0] }, 1, 0] } },
                  0,
                ],
              },
            },
          },
        },
      ])
      .toArray(),
    col(COLLECTIONS.reviews)
      .aggregate([
        { $match: { buyerId } },
        { $group: { _id: null, totalReviews: { $sum: 1 }, averageRating: { $avg: "$rating" } } },
      ])
      .toArray(),
    col(COLLECTIONS.orders)
      .aggregate([
        { $match: { buyerId, ...PAID_COMPLETED } },
        { $sort: { paidAt: -1, createdAt: -1, _id: -1 } },
        { $unwind: "$items" },
        { $limit: 6 },
        {
          $project: {
            orderId: "$_id", orderNumber: 1, paidAt: 1, createdAt: 1,
            productId: "$items.productId", productName: "$items.productName",
            productSlug: "$items.productSlug", productThumbnail: "$items.productThumbnail",
            categoryName: "$items.categoryName", finalPrice: "$items.finalPrice",
            fileType: "$items.fileType", fileSize: "$items.fileSize", downloadCount: "$items.downloadCount",
          },
        },
      ])
      .toArray(),
    col(COLLECTIONS.orders)
      .aggregate([
        { $match: { buyerId, ...PAID_COMPLETED, "items.lastAccessedAt": { $ne: null } } },
        { $unwind: "$items" },
        { $match: { "items.lastAccessedAt": { $ne: null } } },
        { $sort: { "items.lastAccessedAt": -1 } },
        { $limit: 6 },
        {
          $project: {
            orderId: "$_id", orderNumber: 1,
            productId: "$items.productId", productName: "$items.productName",
            productSlug: "$items.productSlug", productThumbnail: "$items.productThumbnail",
            lastAccessedAt: "$items.lastAccessedAt", downloadCount: "$items.downloadCount",
            fileType: "$items.fileType",
          },
        },
      ])
      .toArray(),
  ])

  const s = statsRows[0] ?? {}
  const r = reviewRows[0] ?? {}
  const mapPurchase = (row) => ({
    orderId: String(row.orderId),
    orderNumber: row.orderNumber ?? "",
    productId: String(row.productId ?? ""),
    productName: row.productName ?? "",
    productSlug: row.productSlug ?? "",
    productThumbnail: row.productThumbnail ?? "",
    categoryName: row.categoryName ?? "",
    price: round2(row.finalPrice),
    fileType: row.fileType ?? "",
    fileSize: row.fileSize ?? "",
    downloadCount: row.downloadCount ?? 0,
    date: toIso(row.paidAt ?? row.createdAt),
  })

  return {
    stats: {
      totalPurchases: s.totalPurchases ?? 0,
      paidOrders: s.paidOrders ?? 0,
      completedOrders: s.completedOrders ?? 0,
      totalSpent: round2(s.totalSpent ?? 0),
      downloadableProducts: Array.isArray(s.downloadableProducts)
        ? s.downloadableProducts.filter(Boolean).length
        : 0,
      downloadsRecorded: s.downloadsRecorded ?? 0,
      totalReviews: r.totalReviews ?? 0,
      averageReviewRating: r.averageRating ? Math.round(r.averageRating * 10) / 10 : 0,
    },
    recentPurchases: purchaseRows.map(mapPurchase),
    recentDownloads: downloadRows.map((row) => ({
      orderId: String(row.orderId),
      orderNumber: row.orderNumber ?? "",
      productId: String(row.productId ?? ""),
      productName: row.productName ?? "",
      productSlug: row.productSlug ?? "",
      productThumbnail: row.productThumbnail ?? "",
      fileType: row.fileType ?? "",
      downloadCount: row.downloadCount ?? 0,
      accessedAt: toIso(row.lastAccessedAt),
    })),
    generatedAt: new Date().toISOString(),
  }
}

// ============================== CREATORS ====================================
// Featured creators: approved sellers ranked by published products + sales.
export async function getFeaturedCreators(limit = 4) {
  const rows = await col(COLLECTIONS.users)
    .aggregate([
      { $match: { role: "seller", isBlocked: { $ne: true } } },
      {
        $lookup: {
          from: COLLECTIONS.products,
          localField: "_id",
          foreignField: "sellerId",
          as: "products",
          pipeline: [
            { $match: { status: "approved" } },
            { $project: { totalSales: 1, averageRating: 1, totalReviews: 1 } },
          ],
        },
      },
      { $addFields: { productCount: { $size: "$products" } } },
      { $match: { productCount: { $gt: 0 } } },
      {
        $addFields: {
          salesCount: { $sum: "$products.totalSales" },
          ratingAvg: { $avg: "$products.averageRating" },
        },
      },
      { $sort: { productCount: -1, salesCount: -1, _id: 1 } },
      { $limit: limit },
      {
        $project: {
          name: 1, storeName: 1, profileImage: 1, image: 1, bio: 1, storeDescription: 1,
          createdAt: 1, productCount: 1, salesCount: 1, ratingAvg: 1,
        },
      },
    ])
    .toArray()
  return rows.map((row) => ({
    ...publicCreator(row),
    productCount: row.productCount,
    totalSales: row.salesCount ?? 0,
    averageRating: row.ratingAvg ? Math.round(row.ratingAvg * 10) / 10 : 0,
  }))
}

export { toNumber }
