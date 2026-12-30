// Buyer order queries. Every query is scoped to the authenticated buyer.
import { COLLECTIONS, col } from "../../config/db.js"
import { AppError } from "../../utils/AppError.js"
import { buildPagination, clampInt, toObjectId } from "../../utils/helpers.js"
import { orderDto } from "../../utils/serializers.js"

export async function listBuyerOrders(buyerId, query = {}) {
  const buyer = toObjectId(buyerId)
  const page = clampInt(query.page, { min: 1, max: 10000, fallback: 1 })
  const limit = clampInt(query.limit, { min: 1, max: 50, fallback: 10 })
  const match = { buyerId: buyer }

  if (query.orderStatus && ["pending", "completed", "cancelled", "refunded"].includes(query.orderStatus)) {
    match.orderStatus = query.orderStatus
  }
  if (query.paymentStatus && ["pending", "paid", "failed", "refunded"].includes(query.paymentStatus)) {
    match.paymentStatus = query.paymentStatus
  }

  const collection = col(COLLECTIONS.orders)
  const [total, docs] = await Promise.all([
    collection.countDocuments(match),
    collection
      .find(match)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
  ])

  return {
    orders: docs.map(orderDto),
    pagination: buildPagination({ page, limit, total }),
  }
}

export async function getBuyerOrder(buyerId, orderId) {
  const buyer = toObjectId(buyerId)
  const id = toObjectId(orderId)
  if (!id) throw new AppError(400, "Invalid order id.", "INVALID_ID")
  const doc = await col(COLLECTIONS.orders).findOne({ _id: id, buyerId: buyer })
  if (!doc) throw new AppError(404, "Order not found.", "NOT_FOUND")
  return orderDto(doc)
}
