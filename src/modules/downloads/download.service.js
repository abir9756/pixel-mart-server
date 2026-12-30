// Secure digital downloads: purchases are verified server-side, a short-lived
// signed URL is issued, and the file is streamed from a PRIVATE GridFS bucket.
import { SignJWT, jwtVerify } from "jose"

import { BUCKETS, COLLECTIONS, col } from "../../config/db.js"
import { env } from "../../config/env.js"
import { AppError } from "../../utils/AppError.js"
import { isCompletedPaidOrder, toIso, toObjectId } from "../../utils/helpers.js"
import { getFileInfo, openReadStream } from "../../services/gridfs.js"

const DOWNLOAD_AUDIENCE = "pixelmart-download"
const DOWNLOAD_TTL_SECONDS = 300
const secretKey = () => new TextEncoder().encode(env.downloadTokenSecret)

async function findPurchasedItem(buyerId, productId) {
  const buyer = toObjectId(buyerId)
  const product = await col(COLLECTIONS.products).findOne({ _id: productId })
  const order = await col(COLLECTIONS.orders).findOne(
    {
      buyerId: buyer,
      paymentStatus: "paid",
      orderStatus: "completed",
      "items.productId": productId,
    },
    { sort: { paidAt: -1, createdAt: -1 } }
  )
  if (!order) return {}
  const item = (order.items ?? []).find((entry) => String(entry.productId) === String(productId))
  return { order, item, product }
}

function decodeHeaderFilename(name) {
  return String(name || "pixelmart-download")
    .replace(/[\r\n"]/g, "_")
    .slice(0, 180)
}

export async function authorizeDownload(user, productIdRaw) {
  const productId = toObjectId(productIdRaw)
  if (!productId) throw new AppError(400, "Invalid product id.", "INVALID_ID")

  const { order, item, product } = await findPurchasedItem(user._id, productId)
  if (!order || !item) {
    throw new AppError(403, "You can only download products you have purchased and paid for.", "NOT_PURCHASED")
  }
  if (!isCompletedPaidOrder(order)) {
    throw new AppError(403, "This order is not completed yet.", "ORDER_NOT_COMPLETE")
  }

  const fileKey = String(item.digitalFileKey || product?.digitalFileKey || "")
  if (!/^[a-fA-F0-9]{24}$/.test(fileKey)) {
    throw new AppError(404, "The file for this product is not available. Please contact support.", "FILE_UNAVAILABLE")
  }
  const info = await getFileInfo(BUCKETS.digitalFiles, fileKey)
  if (!info) {
    throw new AppError(404, "The file for this product is unavailable. Please contact support.", "FILE_UNAVAILABLE")
  }

  // Record download activity on the buyer's order item.
  const now = new Date()
  await col(COLLECTIONS.orders).updateOne(
    { _id: order._id, buyerId: order.buyerId, paymentStatus: "paid", orderStatus: "completed" },
    {
      $inc: { "items.$[entry].downloadCount": 1 },
      $set: { "items.$[entry].lastAccessedAt": now, updatedAt: now },
    },
    { arrayFilters: [{ "entry.productId": productId }] }
  )

  const fileName = decodeHeaderFilename(item.fileName || product?.fileName || `${product?.slug || "pixelmart"}-${item.fileType || "file"}`)
  const token = await new SignJWT({
    type: "download",
    orderId: String(order._id),
    productId: String(productId),
    buyerId: String(user._id),
    fileKey,
    fileName,
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuedAt()
    .setAudience(DOWNLOAD_AUDIENCE)
    .setExpirationTime(`${DOWNLOAD_TTL_SECONDS}s`)
    .sign(secretKey())

  return {
    url: `${env.apiUrl}/api/downloads/file?token=${encodeURIComponent(token)}`,
    expiresIn: DOWNLOAD_TTL_SECONDS,
    expiresAt: new Date(Date.now() + DOWNLOAD_TTL_SECONDS * 1000).toISOString(),
    fileName,
    fileType: item.fileType || product?.fileType || "",
    fileSize: item.fileSize || product?.fileSize || "",
    productName: item.productName || product?.name || "",
  }
}

// GET /api/downloads/file?token=... (the signed token IS the capability; it is
// short-lived and re-checked against the order + account on every request).
export async function streamDownload(req, res, next) {
  try {
    const token = String(req.query.token || "")
    if (!token) throw new AppError(401, "Missing download token.", "DOWNLOAD_TOKEN_MISSING")
    let payload
    try {
      const verified = await jwtVerify(token, secretKey(), { audience: DOWNLOAD_AUDIENCE })
      payload = verified.payload
    } catch {
      throw new AppError(401, "This download link is invalid or has expired. Please start the download again.", "DOWNLOAD_TOKEN_INVALID")
    }
    if (payload.type !== "download") throw new AppError(401, "Invalid download token.", "DOWNLOAD_TOKEN_INVALID")

    const buyerId = toObjectId(payload.buyerId)
    const orderId = toObjectId(payload.orderId)
    const productId = toObjectId(payload.productId)
    if (!buyerId || !orderId || !productId) throw new AppError(401, "Invalid download token.", "DOWNLOAD_TOKEN_INVALID")

    const buyer = await col(COLLECTIONS.users).findOne({ _id: buyerId }, { projection: { isBlocked: 1 } })
    if (!buyer || buyer.isBlocked) throw new AppError(403, "Downloads are not available for this account.", "ACCOUNT_BLOCKED")

    const order = await col(COLLECTIONS.orders).findOne({ _id: orderId, buyerId })
    if (!order || !isCompletedPaidOrder(order)) {
      throw new AppError(403, "This purchase is no longer eligible for downloads.", "NOT_PURCHASED")
    }
    const item = (order.items ?? []).find((entry) => String(entry.productId) === String(productId))
    if (!item) throw new AppError(403, "This product is not part of the order.", "NOT_PURCHASED")

    const fileKey = String(payload.fileKey || item.digitalFileKey || "")
    const info = await getFileInfo(BUCKETS.digitalFiles, fileKey)
    if (!info) throw new AppError(404, "The file is unavailable. Please contact support.", "FILE_UNAVAILABLE")

    const fileName = decodeHeaderFilename(payload.fileName || item.fileName || info.filename)
    res.setHeader("Content-Type", info.metadata?.contentType || "application/octet-stream")
    res.setHeader("Content-Length", String(info.length))
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
    res.setHeader("Cache-Control", "private, no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Referrer-Policy", "no-referrer")

    const stream = openReadStream(BUCKETS.digitalFiles, info._id)
    stream.on("error", (error) => next(error))
    stream.pipe(res)
  } catch (error) {
    next(error)
  }
}

// Buyer download library.
export async function listBuyerDownloads(userId) {
  const buyerId = toObjectId(userId)
  const docs = await col(COLLECTIONS.orders)
    .find({ buyerId, paymentStatus: "paid", orderStatus: "completed" })
    .sort({ paidAt: -1, createdAt: -1 })
    .toArray()

  const downloads = []
  for (const order of docs) {
    for (const item of order.items ?? []) {
      downloads.push({
        orderId: String(order._id),
        orderNumber: order.orderNumber ?? "",
        productId: item.productId ? String(item.productId) : "",
        productName: item.productName ?? "",
        productSlug: item.productSlug ?? "",
        productThumbnail: item.productThumbnail ?? "",
        categoryName: item.categoryName ?? "",
        fileType: item.fileType ?? "",
        fileSize: item.fileSize ?? "",
        purchasedAt: toIso(order.paidAt ?? order.createdAt),
        downloadCount: item.downloadCount ?? 0,
        lastAccessedAt: toIso(item.lastAccessedAt),
      })
    }
  }
  downloads.sort((a, b) => new Date(b.purchasedAt ?? 0) - new Date(a.purchasedAt ?? 0))
  const recent = [...downloads]
    .filter((item) => item.lastAccessedAt)
    .sort((a, b) => new Date(b.lastAccessedAt) - new Date(a.lastAccessedAt))
    .slice(0, 6)
  return { downloads, recent }
}
