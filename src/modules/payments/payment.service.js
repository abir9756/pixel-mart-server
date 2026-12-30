// Stripe Checkout: order creation, hosted session creation and server-side
// verification. Prices always come from MongoDB; nothing is trusted from the
// browser except the list of product ids.
import crypto from "node:crypto"
import Stripe from "stripe"

import { COLLECTIONS, col } from "../../config/db.js"
import { env, isStripeConfigured } from "../../config/env.js"
import { AppError } from "../../utils/AppError.js"
import {
  buildPagination,
  calcFinalPrice,
  clampInt,
  escapeRegex,
  round2,
  toNumber,
  toObjectId,
} from "../../utils/helpers.js"
import { orderDto, paymentDto } from "../../utils/serializers.js"
import { pushNotification } from "../../services/notifications.js"

let stripeClient = null
let stripeKeyUsed = null

export function getStripe() {
  if (!isStripeConfigured()) {
    throw new AppError(
      503,
      "Online payments are not configured on this server yet. Add STRIPE_SECRET_KEY to enable checkout.",
      "PAYMENTS_NOT_CONFIGURED"
    )
  }
  if (!stripeClient || stripeKeyUsed !== env.stripeSecretKey) {
    stripeClient = new Stripe(env.stripeSecretKey, { maxNetworkRetries: 1, timeout: 20000 })
    stripeKeyUsed = env.stripeSecretKey
  }
  return stripeClient
}

function stripeError(error, fallback = "Stripe could not process this request. Please try again.") {
  if (error instanceof AppError) return error
  console.error("[stripe]", error?.type || error?.name, error?.message)
  if (error?.type === "StripeInvalidRequestError") {
    return new AppError(400, error.message || "Invalid checkout session.", "STRIPE_INVALID_REQUEST")
  }
  if (error?.type === "StripeAuthenticationError") {
    return new AppError(503, "Stripe credentials on the server are invalid.", "PAYMENTS_MISCONFIGURED")
  }
  if (error?.type === "StripeConnectionError" || error?.type === "StripeAPIError") {
    return new AppError(502, "Stripe is temporarily unavailable. No payment was taken — please try again.", "STRIPE_UNAVAILABLE")
  }
  return new AppError(502, fallback, "STRIPE_ERROR")
}

function generateOrderNumber() {
  return `PM-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`
}

// Snapshot Stripe session fields we are allowed to keep (never card data).
function sessionSummary(session) {
  return {
    id: session.id,
    status: session.status,
    payment_status: session.payment_status,
    amount_total: session.amount_total,
    currency: session.currency,
    mode: session.mode,
    client_reference_id: session.client_reference_id,
    customer_email: session.customer_details?.email || session.customer_email || "",
    payment_intent:
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent?.id || null,
    metadata: session.metadata || {},
  }
}

// ------------------------------ Checkout ------------------------------------
export async function createCheckoutSession(user, payload) {
  const rawIds = Array.isArray(payload?.productIds) ? payload.productIds : []
  const ids = [...new Set(rawIds.map((value) => String(value).trim()).filter(Boolean))]
  if (ids.length === 0) throw new AppError(422, "Your cart is empty. Add at least one product to checkout.", "EMPTY_CART")
  if (ids.length > 20) throw new AppError(422, "You can purchase at most 20 products in one order.", "TOO_MANY_ITEMS")

  const objectIds = ids.map((id) => toObjectId(id))
  if (objectIds.some((id) => !id)) throw new AppError(422, "One or more product ids are invalid.", "INVALID_PRODUCT")

  const productDocs = await col(COLLECTIONS.products)
    .find({ _id: { $in: objectIds }, status: "approved" })
    .toArray()
  const categoryIds = [...new Set(productDocs.map((doc) => String(doc.categoryId)))]
    .map((id) => toObjectId(id))
    .filter(Boolean)
  const categoryDocs = await col(COLLECTIONS.categories)
    .find({ _id: { $in: categoryIds } })
    .toArray()
  const categoryMap = new Map(categoryDocs.map((doc) => [String(doc._id), doc.name]))
  const productMap = new Map(productDocs.map((doc) => [String(doc._id), doc]))

  const unavailable = ids.filter((id) => !productMap.has(id))
  if (unavailable.length > 0) {
    throw new AppError(
      409,
      "One or more products in your cart are no longer available for purchase. Please review your cart.",
      "PRODUCT_UNAVAILABLE",
      { unavailableProductIds: unavailable }
    )
  }

  // Use the client's requested order, but ALWAYS use database pricing.
  const items = ids.map((id) => {
    const product = productMap.get(id)
    const regularPrice = round2(toNumber(product.regularPrice))
    const rawDiscount = product.discountPrice == null ? null : round2(toNumber(product.discountPrice))
    const discountPrice = rawDiscount != null && rawDiscount < regularPrice ? rawDiscount : null
    const finalPrice = calcFinalPrice(regularPrice, discountPrice)
    const commission = round2(finalPrice * env.platformCommissionRate)
    const sellerEarnings = round2(finalPrice - commission)
    return {
      productId: product._id,
      sellerId: product.sellerId,
      productName: product.name,
      productSlug: product.slug,
      productThumbnail: product.thumbnail,
      categoryName: categoryMap.get(String(product.categoryId)) ?? "",
      regularPrice,
      discountPrice,
      finalPrice,
      quantity: 1,
      commission,
      sellerEarnings,
      digitalFileKey: product.digitalFileKey,
      fileName: product.fileName ?? "",
      fileType: product.fileType,
      fileSize: product.fileSize,
      downloadCount: 0,
      lastAccessedAt: null,
    }
  })

  const totalAmount = round2(items.reduce((sum, item) => sum + item.regularPrice, 0))
  const finalAmount = round2(items.reduce((sum, item) => sum + item.finalPrice, 0))
  const discountAmount = round2(totalAmount - finalAmount)
  const now = new Date()

  const orderDoc = {
    orderNumber: generateOrderNumber(),
    buyerId: user._id,
    items,
    totalAmount,
    discountAmount,
    finalAmount,
    currency: env.stripeCurrency,
    paymentStatus: "pending",
    orderStatus: "pending",
    paymentMethod: "card",
    stripeSessionId: null,
    paidAt: null,
    cancelledAt: null,
    createdAt: now,
    updatedAt: now,
  }
  const orderResult = await col(COLLECTIONS.orders).insertOne(orderDoc)
  const orderId = orderResult.insertedId

  let session
  try {
    const stripe = getStripe()
    const metadata = {
      orderId: String(orderId),
      orderNumber: orderDoc.orderNumber,
      buyerId: String(user._id),
      productIds: ids.join(","),
      sellerIds: [...new Set(items.map((item) => String(item.sellerId)))].join(","),
      buyerEmail: user.email,
      amount: finalAmount.toFixed(2),
      currency: env.stripeCurrency,
      productInfo: items.map((item) => `${item.productName} ($${item.finalPrice.toFixed(2)})`).join("; ").slice(0, 480),
    }
    session = await stripe.checkout.sessions.create(
      {
        mode: "payment",
        client_reference_id: String(orderId),
        customer_email: user.email,
        line_items: items.map((item) => ({
          quantity: 1,
          price_data: {
            currency: env.stripeCurrency,
            unit_amount: Math.round(item.finalPrice * 100),
            product_data: {
              name: item.productName.slice(0, 250),
              description: `${item.categoryName || "Digital product"} • Instant download`.slice(0, 250),
            },
          },
        })),
        metadata,
        payment_intent_data: { metadata },
        success_url: `${env.clientUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${env.clientUrl}/checkout/cancelled?session_id={CHECKOUT_SESSION_ID}`,
      },
      { idempotencyKey: `pixelmart-checkout-${orderId}` }
    )
  } catch (error) {
    await col(COLLECTIONS.orders).updateOne(
      { _id: orderId },
      { $set: { paymentStatus: "failed", orderStatus: "cancelled", cancelledAt: new Date(), updatedAt: new Date() } }
    )
    throw stripeError(error, "Could not start checkout with Stripe. Please try again.")
  }

  if (!session?.url) {
    await col(COLLECTIONS.orders).updateOne(
      { _id: orderId },
      { $set: { paymentStatus: "failed", orderStatus: "cancelled", cancelledAt: new Date(), updatedAt: new Date() } }
    )
    throw new AppError(502, "Stripe did not return a checkout URL. Please try again.", "STRIPE_ERROR")
  }

  await Promise.all([
    col(COLLECTIONS.orders).updateOne(
      { _id: orderId, stripeSessionId: null },
      { $set: { stripeSessionId: session.id, updatedAt: new Date() } }
    ),
    col(COLLECTIONS.payments).insertOne({
      orderId,
      buyerId: user._id,
      transactionId: session.id,
      gateway: "stripe",
      amount: finalAmount,
      currency: env.stripeCurrency,
      status: "pending",
      gatewayResponse: sessionSummary(session),
      validatedAt: null,
      createdAt: new Date(),
    }),
  ])

  return {
    orderId: String(orderId),
    orderNumber: orderDoc.orderNumber,
    sessionId: session.id,
    url: session.url,
    summary: { totalAmount, discountAmount, finalAmount, currency: env.stripeCurrency, items: items.length },
  }
}

// --------------------------- Session verification ---------------------------
async function retrieveStripeSession(sessionId) {
  const id = String(sessionId ?? "").trim()
  if (!/^cs_(test|live)_[A-Za-z0-9_]+$/.test(id)) {
    throw new AppError(400, "Invalid checkout session id.", "INVALID_SESSION")
  }
  try {
    return await getStripe().checkout.sessions.retrieve(id)
  } catch (error) {
    throw stripeError(error, "We could not verify this checkout session with Stripe.")
  }
}

async function findOrderForSession(session) {
  const orderId = toObjectId(session.metadata?.orderId)
  const or = [{ stripeSessionId: session.id }]
  if (orderId) or.push({ _id: orderId })
  const order = await col(COLLECTIONS.orders).findOne({ $or: or })
  if (!order) throw new AppError(404, "No PixelMart order matches this checkout session.", "ORDER_NOT_FOUND")
  return order
}

async function markSessionFailed(order, paymentStatus, reason) {
  const now = new Date()
  await col(COLLECTIONS.orders).updateOne(
    { _id: order._id, paymentStatus: { $ne: "paid" } },
    {
      $set: {
        orderStatus: "cancelled",
        cancelledAt: now,
        updatedAt: now,
        ...(paymentStatus ? { paymentStatus } : {}),
      },
    }
  )
  if (paymentStatus) {
    await col(COLLECTIONS.payments).updateOne(
      { transactionId: order.stripeSessionId, status: { $ne: "paid" } },
      { $set: { status: paymentStatus, "gatewayResponse.lastEvent": reason, validatedAt: now } }
    )
  }
}

export async function verifyCheckoutSession(user, sessionId) {
  const session = await retrieveStripeSession(sessionId)
  const order = await findOrderForSession(session)

  // Ownership: a buyer can only verify their own order.
  if (String(order.buyerId) !== String(user._id)) {
    throw new AppError(403, "This checkout session does not belong to your account.", "FORBIDDEN")
  }

  // Metadata / reference consistency checks.
  const meta = session.metadata || {}
  if (
    String(order._id) !== String(meta.orderId || "") ||
    String(session.client_reference_id || "") !== String(order._id) ||
    String(meta.buyerId || "") !== String(order.buyerId)
  ) {
    throw new AppError(400, "Checkout metadata does not match this order.", "METADATA_MISMATCH")
  }
  if (!order.stripeSessionId || order.stripeSessionId !== session.id) {
    throw new AppError(409, "This checkout session is not the one created for this order.", "SESSION_MISMATCH")
  }

  const reloadOrder = () => col(COLLECTIONS.orders).findOne({ _id: order._id })
  const respond = async (status, extra = {}) => ({
    status,
    order: orderDto(await reloadOrder()),
    ...extra,
  })

  // Idempotent: already processed -> just report the current state.
  if (order.paymentStatus === "paid" && order.orderStatus === "completed") {
    return respond("paid", { alreadyProcessed: true })
  }

  if (session.payment_status === "paid") {
    // Amount + currency verification against the database order.
    const expectedAmount = Math.round(Number(order.finalAmount) * 100)
    if (Number(session.amount_total) !== expectedAmount || String(session.currency).toLowerCase() !== String(order.currency).toLowerCase()) {
      await markSessionFailed(order, "failed", "amount_mismatch")
      throw new AppError(400, "The paid amount does not match this order. The order was not completed.", "AMOUNT_MISMATCH")
    }

    const now = new Date()
    // Conditional update makes duplicate / concurrent verification idempotent:
    // only the first request can flip the order from pending -> paid.
    const updated = await col(COLLECTIONS.orders).findOneAndUpdate(
      { _id: order._id, paymentStatus: { $ne: "paid" }, orderStatus: "pending" },
      {
        $set: {
          paymentStatus: "paid",
          orderStatus: "completed",
          paidAt: now,
          updatedAt: now,
          paymentMethod: session.payment_method_types?.[0] || "card",
          transactionId: session.id,
        },
      },
      { returnDocument: "after" }
    )

    if (!updated) {
      const fresh = await reloadOrder()
      if (fresh?.paymentStatus === "paid" && fresh?.orderStatus === "completed") {
        return { status: "paid", order: orderDto(fresh), alreadyProcessed: true }
      }
      return respond("cancelled", {
        message: "This order is no longer awaiting payment. Please contact support if you were charged.",
      })
    }

    // First successful processing: update payment, product sales counters and
    // notify the buyer + sellers. Each step is idempotent on its own.
    const paymentResult = await col(COLLECTIONS.payments).updateOne(
      { transactionId: session.id, status: { $ne: "paid" } },
      {
        $set: {
          status: "paid",
          validatedAt: now,
          gatewayResponse: sessionSummary(session),
        },
      }
    )
    if (paymentResult.modifiedCount === 0) {
      await col(COLLECTIONS.payments).updateOne(
        { transactionId: session.id },
        { $set: { status: "paid", validatedAt: now, gatewayResponse: sessionSummary(session) } }
      )
    }

    await Promise.all(
      items(updated).map((item) =>
        col(COLLECTIONS.products).updateOne(
          { _id: item.productId },
          { $inc: { totalSales: Math.max(1, toNumber(item.quantity, 1)) }, $set: { updatedAt: now } }
        )
      )
    )

    const sellerTotals = new Map()
    for (const item of items(updated)) {
      const key = String(item.sellerId)
      const current = sellerTotals.get(key) ?? { count: 0, net: 0, names: [] }
      current.count += Math.max(1, toNumber(item.quantity, 1))
      current.net += toNumber(item.sellerEarnings)
      current.names.push(item.productName)
      sellerTotals.set(key, current)
    }

    await Promise.all([
      pushNotification(updated.buyerId, {
        type: "payment",
        title: "Payment confirmed",
        message: `Order ${updated.orderNumber} is complete. Your downloads are ready.`,
        link: "/dashboard/buyer/downloads",
      }),
      ...[...sellerTotals.entries()].map(([sellerId, info]) =>
        pushNotification(sellerId, {
          type: "sale",
          title: "You made a sale!",
          message: `${info.names.join(", ")} sold. Estimated earnings: $${round2(info.net).toFixed(2)}.`,
          link: "/dashboard/seller/sales",
        })
      ),
    ])

    return { status: "paid", order: orderDto(updated), alreadyProcessed: false }
  }

  // Not paid yet: report the real Stripe state and record failures/expiry.
  if (session.status === "expired") {
    await markSessionFailed(order, "failed", "session_expired")
    return respond("expired")
  }
  if (session.status === "complete" && session.payment_status !== "paid") {
    return respond("processing")
  }
  return respond("open")
}

function items(order) {
  return Array.isArray(order?.items) ? order.items : []
}

export async function cancelCheckoutSession(user, sessionId) {
  const session = await retrieveStripeSession(sessionId)
  const order = await findOrderForSession(session)
  if (String(order.buyerId) !== String(user._id)) {
    throw new AppError(403, "This checkout session does not belong to your account.", "FORBIDDEN")
  }
  if (order.paymentStatus === "paid") {
    return { status: "paid", order: orderDto(order) }
  }
  if (session.status === "open") {
    try {
      await getStripe().checkout.sessions.expire(session.id)
    } catch (error) {
      console.error("[stripe] could not expire session:", error?.message)
    }
  }
  const stillPaid = await col(COLLECTIONS.orders).findOne({ _id: order._id })
  if (stillPaid?.paymentStatus === "paid") {
    return { status: "paid", order: orderDto(stillPaid) }
  }
  await markSessionFailed(order, "failed", "cancelled_by_buyer")
  const fresh = await col(COLLECTIONS.orders).findOne({ _id: order._id })
  return { status: "cancelled", order: orderDto(fresh) }
}

// -------------------------- Admin payment listing ----------------------------
export async function listAdminPayments(query = {}) {
  const page = clampInt(query.page, { min: 1, max: 10000, fallback: 1 })
  const limit = clampInt(query.limit, { min: 1, max: 50, fallback: 10 })
  const match = {}
  const search = String(query.search ?? "").trim().slice(0, 120)
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" }
    match.$or = [{ transactionId: rx }, { "gatewayResponse.payment_intent": rx }]
  }
  if (query.status && ["pending", "paid", "failed", "refunded"].includes(query.status)) {
    match.status = query.status
  }
  if (query.gateway) match.gateway = String(query.gateway).slice(0, 30)

  const collection = col(COLLECTIONS.payments)
  const [total, docs, statusRows] = await Promise.all([
    collection.countDocuments(match),
    collection
      .aggregate([
        { $match: match },
        { $sort: { createdAt: -1, _id: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        {
          $lookup: {
            from: COLLECTIONS.users,
            localField: "buyerId",
            foreignField: "_id",
            as: "buyerDoc",
            pipeline: [{ $project: { name: 1, email: 1 } }],
          },
        },
        { $unwind: { path: "$buyerDoc", preserveNullAndEmptyArrays: true } },
        {
          $lookup: {
            from: COLLECTIONS.orders,
            localField: "orderId",
            foreignField: "_id",
            as: "orderDoc",
            pipeline: [{ $project: { orderNumber: 1 } }],
          },
        },
        { $unwind: { path: "$orderDoc", preserveNullAndEmptyArrays: true } },
      ])
      .toArray(),
    collection.aggregate([{ $match: match }, { $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
  ])

  const statusCounts = {}
  for (const row of statusRows) statusCounts[row._id] = row.count

  return {
    payments: docs.map((doc) => paymentDto({ ...doc, buyer: doc.buyerDoc, orderNumber: doc.orderDoc?.orderNumber ?? "" })),
    pagination: buildPagination({ page, limit, total }),
    statusCounts,
  }
}

export { sessionSummary }
