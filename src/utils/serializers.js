// Response serializers. They are the ONLY place that decides which document
// fields leave the server, which keeps secrets (password hashes, private
// storage keys, internal payment payloads) out of API responses.
import { toIso, toNumber, round2 } from "./helpers.js"

const APPLICATION_STATUSES = ["pending", "approved", "rejected"]

// Only a real application object with a known status counts as an application.
// Legacy accounts created before the auth hook fix may hold the string "null"
// (or other junk) in sellerApplication; those must be treated as "no application".
export function sellerApplicationDto(application) {
  if (!application || typeof application !== "object") return null
  if (!APPLICATION_STATUSES.includes(application.status)) return null
  return {
    storeName: application.storeName ?? "",
    storeDescription: application.storeDescription ?? "",
    status: application.status,
    submittedAt: toIso(application.submittedAt),
    reviewedAt: toIso(application.reviewedAt),
    reviewedBy: application.reviewedBy ? String(application.reviewedBy) : null,
    rejectionReason: application.rejectionReason ?? "",
  }
}

export function publicUser(user) {
  if (!user) return null
  return {
    id: String(user._id),
    name: user.name ?? "",
    email: user.email ?? "",
    role: user.role ?? "buyer",
    profileImage: user.profileImage || user.image || "",
    phone: user.phone ?? "",
    bio: user.bio ?? "",
    storeName: user.storeName ?? "",
    storeDescription: user.storeDescription ?? "",
    isBlocked: Boolean(user.isBlocked),
    sellerApplication: sellerApplicationDto(user.sellerApplication),
    createdAt: toIso(user.createdAt),
    updatedAt: toIso(user.updatedAt),
  }
}

export function publicCreator(user) {
  if (!user) return null
  return {
    id: String(user._id),
    name: user.storeName || user.name || "PixelMart Creator",
    ownerName: user.name ?? "",
    storeName: user.storeName || user.name || "PixelMart Creator",
    profileImage: user.profileImage || user.image || "",
    bio: user.bio ?? "",
    storeDescription: user.storeDescription ?? "",
    role: user.role ?? "seller",
    createdAt: toIso(user.createdAt),
  }
}

export function categoryDto(doc) {
  if (!doc) return null
  return {
    id: String(doc._id),
    name: doc.name ?? "",
    slug: doc.slug ?? "",
    description: doc.description ?? "",
    image: doc.image ?? "",
    isActive: doc.isActive !== false,
    productCount: doc.productCount ?? undefined,
    createdAt: toIso(doc.createdAt),
  }
}

const REVIEWER_PROJECTION = { name: 1, profileImage: 1, image: 1 }

export function productCard(doc) {
  if (!doc) return null
  const category = doc.categoryDoc ?? doc.category ?? null
  const seller = doc.sellerDoc ?? doc.seller ?? null
  const regularPrice = round2(toNumber(doc.regularPrice))
  const discountPrice =
    doc.discountPrice != null && toNumber(doc.discountPrice) < regularPrice
      ? round2(toNumber(doc.discountPrice))
      : null
  const finalPrice = round2(toNumber(doc.finalPrice, discountPrice ?? regularPrice))

  return {
    id: String(doc._id),
    name: doc.name ?? "",
    slug: doc.slug ?? "",
    shortDescription: doc.shortDescription ?? "",
    thumbnail: doc.thumbnail ?? "",
    categoryId: doc.categoryId ? String(doc.categoryId) : null,
    category: category
      ? { id: String(category._id ?? category.id ?? ""), name: category.name ?? "", slug: category.slug ?? "" }
      : null,
    sellerId: doc.sellerId ? String(doc.sellerId) : null,
    seller: seller
      ? {
          id: String(seller._id ?? seller.id ?? ""),
          name: seller.storeName || seller.name || "PixelMart Creator",
          profileImage: seller.profileImage || seller.image || "",
        }
      : null,
    regularPrice,
    discountPrice,
    finalPrice,
    discountPercent: discountPrice != null && regularPrice > 0
      ? Math.round(((regularPrice - discountPrice) / regularPrice) * 100)
      : 0,
    tags: Array.isArray(doc.tags) ? doc.tags : [],
    fileType: doc.fileType ?? "",
    fileSize: doc.fileSize ?? "",
    status: doc.status ?? "pending",
    totalSales: Math.max(0, Math.floor(toNumber(doc.totalSales))),
    averageRating: Math.round(toNumber(doc.averageRating) * 10) / 10,
    totalReviews: Math.max(0, Math.floor(toNumber(doc.totalReviews))),
    isFeatured: Boolean(doc.isFeatured),
    rejectionReason: doc.rejectionReason ?? "",
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  }
}

// Owner-facing product (seller dashboard): includes private fields that are
// safe for the owning seller (never the private digitalFileKey itself).
export function sellerProductDto(doc) {
  const card = productCard(doc)
  return {
    ...card,
    hasFile: Boolean(doc.digitalFileKey),
    fileName: doc.fileName ?? "",
    previewImages: Array.isArray(doc.previewImages) ? doc.previewImages : [],
  }
}

export function productDetail(doc, { reviews = [], related = [], isWishlisted = false, purchased = false } = {}) {
  const card = productCard(doc)
  return {
    ...card,
    description: doc.description ?? "",
    previewImages: Array.isArray(doc.previewImages) ? doc.previewImages : [],
    reviews,
    related,
    isWishlisted,
    purchased,
  }
}

export function reviewDto(doc) {
  if (!doc) return null
  const buyer = doc.buyerDoc ?? doc.buyer ?? null
  const product = doc.productDoc ?? doc.product ?? null
  return {
    id: String(doc._id),
    productId: doc.productId ? String(doc.productId) : "",
    product: product
      ? {
          id: String(product._id ?? product.id ?? ""),
          name: product.name ?? "",
          slug: product.slug ?? "",
          thumbnail: product.thumbnail ?? "",
        }
      : null,
    buyerId: doc.buyerId ? String(doc.buyerId) : "",
    buyer: buyer
      ? {
          id: String(buyer._id ?? buyer.id ?? ""),
          name: buyer.name ?? "PixelMart buyer",
          profileImage: buyer.profileImage || buyer.image || "",
        }
      : null,
    orderId: doc.orderId ? String(doc.orderId) : "",
    rating: Math.min(5, Math.max(1, Math.floor(toNumber(doc.rating, 5)))),
    comment: doc.comment ?? "",
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  }
}

export function orderItemDto(item) {
  return {
    productId: item.productId ? String(item.productId) : "",
    sellerId: item.sellerId ? String(item.sellerId) : "",
    productName: item.productName ?? "",
    productSlug: item.productSlug ?? "",
    productThumbnail: item.productThumbnail ?? "",
    categoryName: item.categoryName ?? "",
    regularPrice: round2(toNumber(item.regularPrice)),
    discountPrice: item.discountPrice == null ? null : round2(toNumber(item.discountPrice)),
    finalPrice: round2(toNumber(item.finalPrice)),
    quantity: Math.max(1, Math.floor(toNumber(item.quantity, 1))),
    commission: round2(toNumber(item.commission)),
    sellerEarnings: round2(toNumber(item.sellerEarnings)),
    fileType: item.fileType ?? "",
    fileSize: item.fileSize ?? "",
    downloadCount: Math.max(0, Math.floor(toNumber(item.downloadCount))),
    lastAccessedAt: toIso(item.lastAccessedAt),
  }
}

// Buyer-facing order. `digitalFileKey` in items is never exposed here.
export function orderDto(doc) {
  if (!doc) return null
  const buyer = doc.buyerDoc ?? null
  const items = (doc.items ?? []).map(orderItemDto)
  return {
    id: String(doc._id),
    orderNumber: doc.orderNumber ?? String(doc._id).slice(-8).toUpperCase(),
    buyerId: doc.buyerId ? String(doc.buyerId) : "",
    buyer: buyer
      ? {
          id: String(buyer._id),
          name: buyer.name ?? "",
          email: buyer.email ?? "",
          profileImage: buyer.profileImage || buyer.image || "",
        }
      : null,
    items,
    itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
    totalAmount: round2(toNumber(doc.totalAmount)),
    discountAmount: round2(toNumber(doc.discountAmount)),
    finalAmount: round2(toNumber(doc.finalAmount)),
    currency: doc.currency ?? "usd",
    paymentStatus: doc.paymentStatus ?? "pending",
    orderStatus: doc.orderStatus ?? "pending",
    paymentMethod: doc.paymentMethod ?? "card",
    stripeSessionId: doc.stripeSessionId ?? "",
    paidAt: toIso(doc.paidAt),
    cancelledAt: toIso(doc.cancelledAt),
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
    canDownload: doc.paymentStatus === "paid" && doc.orderStatus === "completed",
  }
}

export function paymentDto(doc) {
  if (!doc) return null
  const buyer = doc.buyerDoc ?? null
  return {
    id: String(doc._id),
    orderId: doc.orderId ? String(doc.orderId) : "",
    orderNumber: doc.orderNumber ?? "",
    buyerId: doc.buyerId ? String(doc.buyerId) : "",
    buyer: buyer
      ? { id: String(buyer._id), name: buyer.name ?? "", email: buyer.email ?? "" }
      : null,
    transactionId: doc.transactionId ?? "",
    gateway: doc.gateway ?? "stripe",
    amount: round2(toNumber(doc.amount)),
    currency: (doc.currency ?? "usd").toUpperCase(),
    status: doc.status ?? "pending",
    validatedAt: toIso(doc.validatedAt),
    createdAt: toIso(doc.createdAt),
  }
}

export function notificationDto(doc) {
  return {
    id: String(doc.id ?? doc._id ?? ""),
    type: doc.type ?? "info",
    title: doc.title ?? "",
    message: doc.message ?? "",
    link: doc.link ?? "",
    read: Boolean(doc.read),
    createdAt: toIso(doc.createdAt),
  }
}

export { REVIEWER_PROJECTION }
