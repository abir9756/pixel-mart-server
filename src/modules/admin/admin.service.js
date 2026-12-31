// Admin business logic: user management, seller application review, product
// moderation and order oversight. Admin identity always comes from verifyAdmin.
import { BUCKETS, COLLECTIONS, col } from "../../config/db.js"
import { AppError } from "../../utils/AppError.js"
import {
  buildPagination,
  clampInt,
  escapeRegex,
  round2,
  toIso,
  toNumber,
  toObjectId,
  uniqueStrings,
} from "../../utils/helpers.js"
import { orderDto, productCard, publicUser } from "../../utils/serializers.js"
import { deleteFile } from "../../services/gridfs.js"
import { pushNotification } from "../../services/notifications.js"
import { PUBLIC_LOOKUP_STAGES } from "../products/product.service.js"

const ROLES = ["admin", "buyer", "seller"]
const PRODUCT_STATUSES = ["pending", "approved", "rejected", "archived"]

// ------------------------------ Users ---------------------------------------
export async function listUsers(query = {}) {
  const page = clampInt(query.page, { min: 1, max: 10000, fallback: 1 })
  const limit = clampInt(query.limit, { min: 1, max: 50, fallback: 10 })
  const match = {}

  if (query.role && ROLES.includes(query.role)) match.role = query.role
  if (query.status === "blocked") match.isBlocked = true
  if (query.status === "active") match.isBlocked = { $ne: true }
  const search = String(query.search ?? "").trim().slice(0, 120)
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" }
    match.$or = [{ name: rx }, { email: rx }, { storeName: rx }]
  }

  const collection = col(COLLECTIONS.users)
  const [total, docs, roleRows] = await Promise.all([
    collection.countDocuments(match),
    collection
      .find(match, { projection: { notifications: 0, wishlist: 0 } })
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
    collection.aggregate([{ $group: { _id: "$role", count: { $sum: 1 } } }]).toArray(),
  ])
  const roleCounts = { admin: 0, buyer: 0, seller: 0 }
  for (const row of roleRows) if (row._id in roleCounts) roleCounts[row._id] = row.count

  return {
    users: docs.map(publicUser),
    pagination: buildPagination({ page, limit, total }),
    roleCounts,
  }
}

export async function getUserDetail(userId) {
  const _id = toObjectId(userId)
  if (!_id) throw new AppError(400, "Invalid user id.", "INVALID_ID")
  const user = await col(COLLECTIONS.users).findOne({ _id })
  if (!user) throw new AppError(404, "User not found.", "NOT_FOUND")

  const [buyerStats, sellerStats, reviewCount] = await Promise.all([
    col(COLLECTIONS.orders)
      .aggregate([
        { $match: { buyerId: _id, paymentStatus: "paid" } },
        { $group: { _id: null, orders: { $sum: 1 }, spent: { $sum: "$finalAmount" } } },
      ])
      .toArray(),
    col(COLLECTIONS.products)
      .aggregate([
        { $match: { sellerId: _id } },
        {
          $group: {
            _id: null,
            products: { $sum: 1 },
            approved: { $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] } },
            sales: { $sum: "$totalSales" },
          },
        },
      ])
      .toArray(),
    col(COLLECTIONS.reviews).countDocuments({ buyerId: _id }),
  ])

  return {
    user: publicUser(user),
    stats: {
      paidOrders: buyerStats[0]?.orders ?? 0,
      totalSpent: round2(buyerStats[0]?.spent ?? 0),
      products: sellerStats[0]?.products ?? 0,
      approvedProducts: sellerStats[0]?.approved ?? 0,
      totalSales: sellerStats[0]?.sales ?? 0,
      reviews: reviewCount,
    },
  }
}

async function countActiveAdmins(excludeId = null) {
  const filter = { role: "admin", isBlocked: { $ne: true } }
  if (excludeId) filter._id = { $ne: excludeId }
  return col(COLLECTIONS.users).countDocuments(filter)
}

export async function changeUserRole(admin, userId, nextRole) {
  if (!ROLES.includes(nextRole)) throw new AppError(422, "Role must be admin, buyer or seller.", "VALIDATION_ERROR")
  const _id = toObjectId(userId)
  if (!_id) throw new AppError(400, "Invalid user id.", "INVALID_ID")
  const target = await col(COLLECTIONS.users).findOne({ _id })
  if (!target) throw new AppError(404, "User not found.", "NOT_FOUND")

  if (String(target._id) === String(admin._id) && target.role !== nextRole) {
    throw new AppError(409, "You cannot change your own admin role. Ask another administrator.", "SELF_ROLE_CHANGE")
  }
  if (target.role === "admin" && nextRole !== "admin") {
    const others = await countActiveAdmins(target._id)
    if (others < 1) {
      throw new AppError(409, "PixelMart must keep at least one active administrator.", "LAST_ADMIN")
    }
  }
  if (target.role === nextRole) return publicUser(target)

  const now = new Date()
  const update = { role: nextRole, updatedAt: now }
  if (nextRole === "seller") {
    const application =
      target.sellerApplication && typeof target.sellerApplication === "object" ? target.sellerApplication : null
    if (!application || application.status !== "approved") {
      update.sellerApplication = {
        storeName: application?.storeName || target.storeName || target.name,
        storeDescription: application?.storeDescription || target.storeDescription || "",
        status: "approved",
        submittedAt: application?.submittedAt || now,
        reviewedAt: now,
        reviewedBy: admin._id,
        rejectionReason: "",
      }
    }
  }

  const updated = await col(COLLECTIONS.users).findOneAndUpdate(
    { _id }, { $set: update }, { returnDocument: "after" }
  )
  await pushNotification(_id, {
    type: "account",
    title: "Your account role was updated",
    message: `An administrator changed your PixelMart role to ${nextRole}.`,
    link: "/dashboard",
  })
  return publicUser(updated)
}

export async function setUserBlocked(admin, userId, blocked) {
  const _id = toObjectId(userId)
  if (!_id) throw new AppError(400, "Invalid user id.", "INVALID_ID")
  const target = await col(COLLECTIONS.users).findOne({ _id })
  if (!target) throw new AppError(404, "User not found.", "NOT_FOUND")

  if (String(target._id) === String(admin._id)) {
    throw new AppError(409, "You cannot block your own admin account.", "SELF_BLOCK")
  }
  if (blocked && target.role === "admin") {
    const others = await countActiveAdmins(target._id)
    if (others < 1) throw new AppError(409, "PixelMart must keep at least one active administrator.", "LAST_ADMIN")
  }

  const now = new Date()
  const updated = await col(COLLECTIONS.users).findOneAndUpdate(
    { _id },
    { $set: { isBlocked: Boolean(blocked), updatedAt: now } },
    { returnDocument: "after" }
  )
  if (!blocked) {
    await pushNotification(_id, {
      type: "account",
      title: "Your account has been restored",
      message: "An administrator unblocked your PixelMart account. Welcome back!",
      link: "/dashboard",
    })
  }
  return publicUser(updated)
}

// ------------------------ Seller applications -------------------------------
export async function listSellerApplications(query = {}) {
  const page = clampInt(query.page, { min: 1, max: 10000, fallback: 1 })
  const limit = clampInt(query.limit, { min: 1, max: 50, fallback: 10 })
  const match = { "sellerApplication.status": { $in: ["pending", "approved", "rejected"] } }
  if (query.status && ["pending", "approved", "rejected"].includes(query.status)) {
    match["sellerApplication.status"] = query.status
  }
  const search = String(query.search ?? "").trim().slice(0, 120)
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" }
    match.$or = [{ name: rx }, { email: rx }, { "sellerApplication.storeName": rx }]
  }

  const collection = col(COLLECTIONS.users)
  const [total, docs, statusRows] = await Promise.all([
    collection.countDocuments(match),
    collection
      .find(match, { projection: { notifications: 0, wishlist: 0 } })
      .sort({ "sellerApplication.status": 1, "sellerApplication.submittedAt": -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
    collection.aggregate([
      { $match: { "sellerApplication.status": { $in: ["pending", "approved", "rejected"] } } },
      { $group: { _id: "$sellerApplication.status", count: { $sum: 1 } } },
    ]).toArray(),
  ])

  const statusCounts = { pending: 0, approved: 0, rejected: 0 }
  for (const row of statusRows) if (row._id in statusCounts) statusCounts[row._id] = row.count

  const applications = docs
    .map((doc) => ({
      user: publicUser(doc),
      application: publicUser(doc).sellerApplication,
    }))
    .sort((a, b) => {
      const rank = { pending: 0, rejected: 1, approved: 2 }
      const diff = (rank[a.application?.status] ?? 3) - (rank[b.application?.status] ?? 3)
      if (diff !== 0) return diff
      return new Date(b.application?.submittedAt ?? 0) - new Date(a.application?.submittedAt ?? 0)
    })

  return { applications, pagination: buildPagination({ page, limit, total }), statusCounts }
}

export async function reviewSellerApplication(admin, userId, action, reason = "") {
  const _id = toObjectId(userId)
  if (!_id) throw new AppError(400, "Invalid user id.", "INVALID_ID")
  if (!["approve", "reject"].includes(action)) throw new AppError(422, "Unknown review action.", "VALIDATION_ERROR")

  const target = await col(COLLECTIONS.users).findOne({ _id })
  if (!target) throw new AppError(404, "User not found.", "NOT_FOUND")
  const application =
    target.sellerApplication && typeof target.sellerApplication === "object" ? target.sellerApplication : null
  if (!application || !application.status) throw new AppError(404, "This user has no seller application.", "NOT_FOUND")
  if (application.status !== "pending") {
    throw new AppError(409, `This application was already ${application.status}.`, "APPLICATION_ALREADY_REVIEWED")
  }

  const now = new Date()
  if (action === "approve") {
    const updated = await col(COLLECTIONS.users).findOneAndUpdate(
      { _id, "sellerApplication.status": "pending" },
      {
        $set: {
          role: "seller",
          "sellerApplication.status": "approved",
          "sellerApplication.reviewedAt": now,
          "sellerApplication.reviewedBy": admin._id,
          "sellerApplication.rejectionReason": "",
          storeName: application.storeName,
          storeDescription: application.storeDescription,
          updatedAt: now,
        },
      },
      { returnDocument: "after" }
    )
    if (!updated) throw new AppError(409, "Application was already reviewed.", "APPLICATION_ALREADY_REVIEWED")
    await pushNotification(_id, {
      type: "seller-application",
      title: "Your seller application was approved",
      message: `Welcome to PixelMart sellers, ${application.storeName || "creator"}! You can now publish products from your seller dashboard.`,
      link: "/dashboard/seller",
    })
    return publicUser(updated)
  }

  const rejectionReason = String(reason ?? "").trim()
  if (rejectionReason.length < 3) throw new AppError(422, "A rejection reason is required.", "VALIDATION_ERROR")
  const updated = await col(COLLECTIONS.users).findOneAndUpdate(
    { _id, "sellerApplication.status": "pending" },
    {
      $set: {
        "sellerApplication.status": "rejected",
        "sellerApplication.reviewedAt": now,
        "sellerApplication.reviewedBy": admin._id,
        "sellerApplication.rejectionReason": rejectionReason.slice(0, 500),
        updatedAt: now,
      },
    },
    { returnDocument: "after" }
  )
  if (!updated) throw new AppError(409, "Application was already reviewed.", "APPLICATION_ALREADY_REVIEWED")
  await pushNotification(_id, {
    type: "seller-application",
    title: "Your seller application was not approved",
    message: `Reason: ${rejectionReason.slice(0, 400)}. You can update your details and apply again.`,
    link: "/become-seller",
  })
  return publicUser(updated)
}

// -------------------------- Product moderation -------------------------------
export async function listAdminProducts(query = {}) {
  const page = clampInt(query.page, { min: 1, max: 10000, fallback: 1 })
  const limit = clampInt(query.limit, { min: 1, max: 50, fallback: 10 })
  const match = {}
  if (query.status && PRODUCT_STATUSES.includes(query.status)) match.status = query.status
  if (query.categoryId) {
    const categoryId = toObjectId(query.categoryId)
    if (categoryId) match.categoryId = categoryId
  }
  const search = String(query.search ?? "").trim().slice(0, 120)
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" }
    match.$or = [
      { name: rx },
      { shortDescription: rx },
      { tags: rx },
      { fileType: rx },
      { "sellerDoc.name": rx },
      { "sellerDoc.storeName": rx },
      { "sellerDoc.email": rx },
      { "categoryDoc.name": rx },
    ]
  }

  const sorts = {
    newest: { createdAt: -1, _id: -1 },
    oldest: { createdAt: 1, _id: 1 },
    "price-high": { finalPrice: -1, _id: 1 },
    "price-low": { finalPrice: 1, _id: 1 },
    "sales-desc": { totalSales: -1, _id: 1 },
    name: { name: 1, _id: 1 },
  }
  const sort = sorts[query.sort] ?? sorts.newest

  const [rows] = await col(COLLECTIONS.products)
    .aggregate([
      { $match: { status: { $in: PRODUCT_STATUSES } } },
      {
        $lookup: {
          from: COLLECTIONS.users, localField: "sellerId", foreignField: "_id", as: "sellerDoc",
          pipeline: [{ $project: { name: 1, storeName: 1, email: 1, profileImage: 1, image: 1 } }],
        },
      },
      { $unwind: { path: "$sellerDoc", preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: COLLECTIONS.categories, localField: "categoryId", foreignField: "_id", as: "categoryDoc",
          pipeline: [{ $project: { name: 1, slug: 1 } }],
        },
      },
      { $unwind: { path: "$categoryDoc", preserveNullAndEmptyArrays: true } },
      { $match: match },
      {
        $facet: {
          items: [{ $sort: sort }, { $skip: (page - 1) * limit }, { $limit: limit }],
          total: [{ $count: "count" }],
          statusCounts: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
        },
      },
    ])
    .toArray()

  const total = rows?.total?.[0]?.count ?? 0
  const statusCounts = { pending: 0, approved: 0, rejected: 0, archived: 0, all: 0 }
  for (const row of rows?.statusCounts ?? []) {
    statusCounts[row._id] = row.count
    statusCounts.all += row.count
  }

  return {
    products: (rows?.items ?? []).map((doc) => ({
      ...productCard(doc),
      seller: doc.sellerDoc
        ? {
            id: String(doc.sellerDoc._id ?? doc.sellerId),
            name: doc.sellerDoc.storeName || doc.sellerDoc.name || "PixelMart Creator",
            ownerName: doc.sellerDoc.name ?? "",
            email: doc.sellerDoc.email ?? "",
            profileImage: doc.sellerDoc.profileImage || doc.sellerDoc.image || "",
          }
        : null,
    })),
    pagination: buildPagination({ page, limit, total }),
    statusCounts,
  }
}

export async function adminProductAction(admin, productId, action, payload = {}) {
  const _id = toObjectId(productId)
  if (!_id) throw new AppError(400, "Invalid product id.", "INVALID_ID")
  const product = await col(COLLECTIONS.products).findOne({ _id })
  if (!product) throw new AppError(404, "Product not found.", "NOT_FOUND")
  const now = new Date()

  if (action === "approve") {
    if (product.status === "approved") return { id: String(_id), status: "approved" }
    await col(COLLECTIONS.products).updateOne(
      { _id },
      { $set: { status: "approved", rejectionReason: "", updatedAt: now, approvedAt: now, approvedBy: admin._id } }
    )
    await pushNotification(product.sellerId, {
      type: "product",
      title: "Product approved",
      message: `"${product.name}" is now live on the PixelMart marketplace.`,
      link: "/dashboard/seller/products",
    })
    return { id: String(_id), status: "approved" }
  }

  if (action === "reject") {
    const reason = String(payload.reason ?? "").trim()
    if (reason.length < 3) throw new AppError(422, "A rejection reason is required.", "VALIDATION_ERROR")
    await col(COLLECTIONS.products).updateOne(
      { _id },
      { $set: { status: "rejected", rejectionReason: reason.slice(0, 500), isFeatured: false, updatedAt: now, reviewedAt: now, reviewedBy: admin._id } }
    )
    await pushNotification(product.sellerId, {
      type: "product",
      title: "Product needs changes",
      message: `"${product.name}" was rejected. Reason: ${reason.slice(0, 350)}`,
      link: "/dashboard/seller/products",
    })
    return { id: String(_id), status: "rejected", rejectionReason: reason.slice(0, 500) }
  }

  if (action === "archive") {
    await col(COLLECTIONS.products).updateOne(
      { _id },
      { $set: { status: "archived", isFeatured: false, updatedAt: now } }
    )
    await pushNotification(product.sellerId, {
      type: "product",
      title: "Product archived",
      message: `"${product.name}" was archived by a marketplace administrator.`,
      link: "/dashboard/seller/products",
    })
    return { id: String(_id), status: "archived" }
  }

  if (action === "feature") {
    if (product.status !== "approved") throw new AppError(409, "Only approved products can be featured.", "NOT_APPROVED")
    const featured = Boolean(payload.featured)
    await col(COLLECTIONS.products).updateOne({ _id }, { $set: { isFeatured: featured, updatedAt: now } })
    return { id: String(_id), isFeatured: featured }
  }

  if (action === "delete") {
    await col(COLLECTIONS.products).deleteOne({ _id })
    const referencedByOrder = await col(COLLECTIONS.orders).findOne(
      { "items.digitalFileKey": product.digitalFileKey },
      { projection: { _id: 1 } }
    )
    if (!referencedByOrder) await deleteFile(BUCKETS.digitalFiles, product.digitalFileKey)
    await pushNotification(product.sellerId, {
      type: "product",
      title: "Product removed",
      message: `"${product.name}" was removed from PixelMart by an administrator.`,
      link: "/dashboard/seller/products",
    })
    return { id: String(_id), deleted: true }
  }

  throw new AppError(422, "Unknown product action.", "VALIDATION_ERROR")
}

// ----------------------------- Orders (admin) -------------------------------
export async function listAdminOrders(query = {}) {
  const page = clampInt(query.page, { min: 1, max: 10000, fallback: 1 })
  const limit = clampInt(query.limit, { min: 1, max: 50, fallback: 10 })

  const pipeline = [
    {
      $lookup: {
        from: COLLECTIONS.users, localField: "buyerId", foreignField: "_id", as: "buyerDoc",
        pipeline: [{ $project: { name: 1, email: 1, profileImage: 1, image: 1 } }],
      },
    },
    { $unwind: { path: "$buyerDoc", preserveNullAndEmptyArrays: true } },
  ]
  const match = {}
  const search = String(query.search ?? "").trim().slice(0, 120)
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" }
    match.$or = [{ orderNumber: rx }, { "buyerDoc.email": rx }, { "buyerDoc.name": rx }]
  }
  if (query.orderStatus && ["pending", "completed", "cancelled", "refunded"].includes(query.orderStatus)) {
    match.orderStatus = query.orderStatus
  }
  if (query.paymentStatus && ["pending", "paid", "failed", "refunded"].includes(query.paymentStatus)) {
    match.paymentStatus = query.paymentStatus
  }
  if (Object.keys(match).length) pipeline.push({ $match: match })

  const [rows] = await col(COLLECTIONS.orders)
    .aggregate([
      ...pipeline,
      {
        $facet: {
          items: [{ $sort: { createdAt: -1, _id: -1 } }, { $skip: (page - 1) * limit }, { $limit: limit }],
          total: [{ $count: "count" }],
        },
      },
    ])
    .toArray()

  const [orderStatusRows, paymentStatusRows] = await Promise.all([
    col(COLLECTIONS.orders).aggregate([{ $group: { _id: "$orderStatus", count: { $sum: 1 } } }]).toArray(),
    col(COLLECTIONS.orders).aggregate([{ $group: { _id: "$paymentStatus", count: { $sum: 1 } } }]).toArray(),
  ])
  const orderStatusCounts = { all: 0, pending: 0, completed: 0, cancelled: 0, refunded: 0 }
  for (const row of orderStatusRows) { orderStatusCounts[row._id] = row.count; orderStatusCounts.all += row.count }
  const paymentStatusCounts = { pending: 0, paid: 0, failed: 0, refunded: 0 }
  for (const row of paymentStatusRows) paymentStatusCounts[row._id] = row.count

  const total = rows?.total?.[0]?.count ?? 0
  return {
    orders: (rows?.items ?? []).map((doc) => orderDto({ ...doc, buyerDoc: doc.buyerDoc })),
    pagination: buildPagination({ page, limit, total }),
    orderStatusCounts,
    paymentStatusCounts,
  }
}

export async function getAdminOrder(orderId) {
  const _id = toObjectId(orderId)
  if (!_id) throw new AppError(400, "Invalid order id.", "INVALID_ID")
  const doc = await col(COLLECTIONS.orders).findOne({ _id })
  if (!doc) throw new AppError(404, "Order not found.", "NOT_FOUND")
  const buyer = await col(COLLECTIONS.users).findOne(
    { _id: doc.buyerId },
    { projection: { name: 1, email: 1, profileImage: 1, image: 1 } }
  )
  const payments = await col(COLLECTIONS.payments)
    .find({ orderId: _id })
    .sort({ createdAt: -1 })
    .toArray()
  return {
    order: orderDto({ ...doc, buyerDoc: buyer }),
    payments: payments.map((payment) => ({
      id: String(payment._id),
      transactionId: payment.transactionId,
      gateway: payment.gateway,
      amount: payment.amount,
      currency: payment.currency,
      status: payment.status,
      validatedAt: toIso(payment.validatedAt),
      createdAt: toIso(payment.createdAt),
    })),
  }
}

export { uniqueStrings, toNumber }
