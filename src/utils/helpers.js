// Small pure helpers shared by services and controllers.
import { ObjectId } from "mongodb"

export function toObjectId(value) {
  if (!value) return null
  if (value instanceof ObjectId) return value
  const text = String(value).trim()
  if (!/^[a-fA-F0-9]{24}$/.test(text)) return null
  return new ObjectId(text)
}

export function round2(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.round((number + Number.EPSILON) * 100) / 100
}

export function toNumber(value, fallback = 0) {
  if (value == null || value === "") return fallback
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

export function clampInt(value, { min = 1, max = 100, fallback = 1 } = {}) {
  const number = Number.parseInt(String(value ?? ""), 10)
  if (!Number.isFinite(number)) return fallback
  return Math.min(Math.max(number, min), max)
}

export function parsePagination(query, { defaultLimit = 12, maxLimit = 48 } = {}) {
  const page = clampInt(query.page, { min: 1, max: 100000, fallback: 1 })
  const limit = clampInt(query.limit, { min: 1, max: maxLimit, fallback: defaultLimit })
  return { page, limit, skip: (page - 1) * limit }
}

export function buildPagination({ page, limit, total }) {
  const totalPages = Math.max(1, Math.ceil(total / limit))
  return {
    page,
    pageSize: limit,
    total,
    totalPages,
    hasPreviousPage: page > 1,
    hasNextPage: page < totalPages,
  }
}

export function escapeRegex(text) {
  return String(text ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function slugify(text) {
  return String(text ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
}

export function uniqueStrings(values, { max = 20, maxLength = 40 } = {}) {
  if (!Array.isArray(values)) return []
  const seen = new Set()
  const result = []
  for (const raw of values) {
    const value = String(raw ?? "").trim()
    if (!value) continue
    const key = value.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(value.slice(0, maxLength))
    if (result.length >= max) break
  }
  return result
}

export function toIso(value) {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export function isPaidOrder(order) {
  return (
    order?.paymentStatus === "paid" &&
    order?.orderStatus !== "cancelled" &&
    order?.orderStatus !== "refunded"
  )
}

export function isCompletedPaidOrder(order) {
  return order?.paymentStatus === "paid" && order?.orderStatus === "completed"
}

export function calcFinalPrice(regularPrice, discountPrice) {
  const regular = round2(regularPrice)
  if (discountPrice == null || discountPrice === "") return regular
  const rawDiscount = Number(discountPrice)
  if (!Number.isFinite(rawDiscount)) return regular
  const discount = round2(rawDiscount)
  if (discount < 0) return regular
  return discount < regular ? discount : regular
}

export function formatBytes(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return "0 KB"
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function monthKey(date) {
  const d = date instanceof Date ? date : new Date(date)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`
}

// Last N months (oldest first) as [{ key: '2026-01', label: 'Jan 26' }]
export function lastMonths(count = 6, now = new Date()) {
  const list = []
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1))
    list.push({
      key: monthKey(d),
      label: d.toLocaleString("en-US", { month: "short", timeZone: "UTC" }),
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      start: d,
    })
  }
  return list
}

export function firstDayMonthsAgo(count, now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (count - 1), 1))
}
