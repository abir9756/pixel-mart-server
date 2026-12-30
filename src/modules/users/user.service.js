// Profile, embedded wishlist and notifications for the authenticated user.
import { ObjectId } from "mongodb"

import { COLLECTIONS, col } from "../../config/db.js"
import { AppError } from "../../utils/AppError.js"
import { toObjectId } from "../../utils/helpers.js"
import { notificationDto, productCard, publicUser } from "../../utils/serializers.js"
import { PUBLIC_LOOKUP_STAGES, PUBLIC_STATUS, PROJECT_STAGE } from "../products/product.service.js"

export function getMe(user) {
  const notifications = Array.isArray(user.notifications) ? user.notifications : []
  return {
    user: publicUser(user),
    unreadNotifications: notifications.filter((item) => !item.read).length,
  }
}

export async function updateMyProfile(userId, payload) {
  const _id = toObjectId(userId)
  const update = {}
  const unset = {}

  if (payload.name !== undefined) {
    const name = String(payload.name).trim()
    if (name.length < 2 || name.length > 80) throw new AppError(422, "Name must be between 2 and 80 characters.", "VALIDATION_ERROR")
    update.name = name
  }
  if (payload.profileImage !== undefined) {
    const image = String(payload.profileImage ?? "").trim()
    if (image && !/^(https?:\/\/|\/api\/images\/|\/images\/)/i.test(image)) {
      throw new AppError(422, "Profile image must be a valid image URL.", "VALIDATION_ERROR")
    }
    update.profileImage = image
    update.image = image
  }
  if (payload.phone !== undefined) {
    const phone = String(payload.phone ?? "").trim()
    if (phone && !/^[+()\-\s\d]{6,20}$/.test(phone)) throw new AppError(422, "Enter a valid phone number.", "VALIDATION_ERROR")
    update.phone = phone
  }
  if (payload.bio !== undefined) {
    const bio = String(payload.bio ?? "").trim()
    if (bio.length > 500) throw new AppError(422, "Bio cannot exceed 500 characters.", "VALIDATION_ERROR")
    update.bio = bio
  }
  if (payload.email !== undefined) {
    const email = String(payload.email).trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError(422, "Enter a valid email address.", "VALIDATION_ERROR")
    const existing = await col(COLLECTIONS.users).findOne({ email, _id: { $ne: _id } }, { projection: { _id: 1 } })
    if (existing) throw new AppError(409, "That email address is already in use.", "EMAIL_IN_USE")
    update.email = email
  }

  update.updatedAt = new Date()
  const updated = await col(COLLECTIONS.users).findOneAndUpdate(
    { _id },
    Object.keys(unset).length ? { $set: update, $unset: unset } : { $set: update },
    { returnDocument: "after" }
  )
  if (!updated) throw new AppError(404, "User not found.", "NOT_FOUND")
  return publicUser(updated)
}

// ----------------------------- Notifications -------------------------------
export function listNotifications(user) {
  const notifications = (Array.isArray(user.notifications) ? user.notifications : [])
    .map(notificationDto)
    .sort((a, b) => new Date(b.createdAt ?? 0) - new Date(a.createdAt ?? 0))
  return { notifications, unreadCount: notifications.filter((n) => !n.read).length }
}

export async function markNotificationRead(userId, notificationId) {
  const _id = toObjectId(userId)
  const wanted = String(notificationId ?? "")
  const user = await col(COLLECTIONS.users).findOne({ _id }, { projection: { notifications: 1 } })
  if (!user) throw new AppError(404, "User not found.", "NOT_FOUND")
  const list = Array.isArray(user.notifications) ? user.notifications : []
  const target = list.find((item) => String(item._id) === wanted)
  if (!target) throw new AppError(404, "Notification not found.", "NOT_FOUND")
  await col(COLLECTIONS.users).updateOne(
    { _id, "notifications._id": target._id },
    { $set: { "notifications.$.read": true } }
  )
  return { id: wanted }
}

export async function markAllNotificationsRead(userId) {
  const _id = toObjectId(userId)
  await col(COLLECTIONS.users).updateOne(
    { _id },
    { $set: { "notifications.$[].read": true } }
  )
  return { ok: true }
}

// ------------------------------- Wishlist ----------------------------------
export async function getWishlist(userId) {
  const _id = toObjectId(userId)
  const user = await col(COLLECTIONS.users).findOne({ _id }, { projection: { wishlist: 1 } })
  const ids = (user?.wishlist ?? []).map((value) => toObjectId(value)).filter(Boolean)
  if (!ids.length) return []
  const products = await col(COLLECTIONS.products)
    .aggregate([
      { $match: { ...PUBLIC_STATUS, _id: { $in: ids } } },
      ...PUBLIC_LOOKUP_STAGES,
      PROJECT_STAGE,
    ])
    .toArray()
  const order = new Map(ids.map((id, index) => [String(id), index]))
  return products
    .map(productCard)
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
}

export async function addToWishlist(userId, productId) {
  const _id = toObjectId(userId)
  const pid = toObjectId(productId)
  if (!pid) throw new AppError(400, "Invalid product id.", "INVALID_ID")
  const product = await col(COLLECTIONS.products).findOne(
    { _id: pid, ...PUBLIC_STATUS },
    { projection: { _id: 1 } }
  )
  if (!product) throw new AppError(404, "Product not found or not available.", "NOT_FOUND")
  await col(COLLECTIONS.users).updateOne({ _id }, { $addToSet: { wishlist: pid } })
  return { productId: String(pid), wishlisted: true }
}

export async function removeFromWishlist(userId, productId) {
  const _id = toObjectId(userId)
  const pid = toObjectId(productId)
  if (!pid) throw new AppError(400, "Invalid product id.", "INVALID_ID")
  await col(COLLECTIONS.users).updateOne({ _id }, { $pull: { wishlist: pid } })
  return { productId: String(pid), wishlisted: false }
}

export { ObjectId }
