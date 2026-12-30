// Unit tests for pure helpers (no database or network required).
import test from "node:test"
import assert from "node:assert/strict"
import { ObjectId } from "mongodb"

import { AppError } from "../utils/AppError.js"
import {
  buildPagination,
  calcFinalPrice,
  clampInt,
  escapeRegex,
  firstDayMonthsAgo,
  formatBytes,
  isCompletedPaidOrder,
  isPaidOrder,
  lastMonths,
  monthKey,
  parsePagination,
  round2,
  slugify,
  toIso,
  toNumber,
  toObjectId,
  uniqueStrings,
} from "../utils/helpers.js"

test("toObjectId accepts 24-hex strings and ObjectIds, rejects junk", () => {
  const id = new ObjectId()
  assert.equal(String(toObjectId(id)), String(id))
  assert.equal(String(toObjectId(String(id))), String(id))
  assert.equal(toObjectId("not-an-id"), null)
  assert.equal(toObjectId(""), null)
  assert.equal(toObjectId(null), null)
  assert.equal(toObjectId("123456789012"), null)
})

test("round2 and calcFinalPrice round money to two decimals", () => {
  assert.equal(round2(0.1 + 0.2), 0.3)
  assert.equal(round2("19.999"), 20)
  assert.equal(round2(undefined), 0)
  assert.equal(calcFinalPrice(69, 49), 49)
  assert.equal(calcFinalPrice(49, null), 49)
  assert.equal(calcFinalPrice(49, ""), 49)
  // A discount above the regular price never increases the price.
  assert.equal(calcFinalPrice(49, 99), 49)
  // Negative or invalid discounts fall back to the regular price.
  assert.equal(calcFinalPrice(49, -5), 49)
  assert.equal(calcFinalPrice(49, "abc"), 49)
  assert.equal(calcFinalPrice("19.99", "9.99"), 9.99)
})

test("toNumber and clampInt handle missing or invalid input", () => {
  assert.equal(toNumber("42"), 42)
  assert.equal(toNumber("", 7), 7)
  assert.equal(toNumber(null, 3), 3)
  assert.equal(toNumber("abc", 5), 5)
  assert.equal(clampInt("5", { min: 1, max: 10, fallback: 1 }), 5)
  assert.equal(clampInt("0", { min: 1, max: 10, fallback: 3 }), 1)
  assert.equal(clampInt("999", { min: 1, max: 10, fallback: 3 }), 10)
  assert.equal(clampInt("nope", { min: 1, max: 10, fallback: 3 }), 3)
})

test("pagination helpers clamp input and compute page metadata", () => {
  assert.deepEqual(parsePagination({ page: "3", limit: "500" }), { page: 3, limit: 48, skip: 96 })
  assert.deepEqual(parsePagination({}), { page: 1, limit: 12, skip: 0 })
  assert.deepEqual(parsePagination({ page: "-2", limit: "0" }), { page: 1, limit: 1, skip: 0 })
  assert.deepEqual(buildPagination({ page: 2, limit: 10, total: 25 }), {
    page: 2,
    pageSize: 10,
    total: 25,
    totalPages: 3,
    hasPreviousPage: true,
    hasNextPage: true,
  })
  assert.equal(buildPagination({ page: 1, limit: 10, total: 0 }).totalPages, 1)
})

test("escapeRegex neutralises regular expression syntax", () => {
  assert.equal(escapeRegex("a.b*c?"), "a\\.b\\*c\\?")
  assert.equal(escapeRegex("(x)[y]"), "\\(x\\)\\[y\\]")
  assert.equal(escapeRegex(null), "")
})

test("slugify produces URL safe lowercase slugs", () => {
  assert.equal(slugify("SaaS Dashboard Kit!"), "saas-dashboard-kit")
  assert.equal(slugify("  UI Kits & Templates  "), "ui-kits-templates")
  assert.equal(slugify("---"), "")
  assert.equal(slugify("A".repeat(120)).length, 80)
})

test("uniqueStrings trims, de-duplicates case-insensitively and caps length", () => {
  assert.deepEqual(uniqueStrings(["React", " react ", "Vue", "", null, "Svelte", "Angular", "Remix"], { max: 3 }), [
    "React",
    "Vue",
    "Svelte",
  ])
  assert.deepEqual(uniqueStrings(["toolongvalue"], { maxLength: 4 }), ["tool"])
  assert.deepEqual(uniqueStrings("not-an-array"), [])
})

test("toIso returns null for empty or invalid dates", () => {
  assert.equal(toIso("2026-01-01T00:00:00.000Z"), "2026-01-01T00:00:00.000Z")
  assert.equal(toIso(new Date("2026-01-01T00:00:00.000Z")), "2026-01-01T00:00:00.000Z")
  assert.equal(toIso("not a date"), null)
  assert.equal(toIso(null), null)
})

test("order helpers only treat paid, non-cancelled, non-refunded orders as paid", () => {
  assert.equal(isPaidOrder({ paymentStatus: "paid", orderStatus: "completed" }), true)
  assert.equal(isPaidOrder({ paymentStatus: "paid", orderStatus: "pending" }), true)
  assert.equal(isPaidOrder({ paymentStatus: "paid", orderStatus: "cancelled" }), false)
  assert.equal(isPaidOrder({ paymentStatus: "paid", orderStatus: "refunded" }), false)
  assert.equal(isPaidOrder({ paymentStatus: "pending", orderStatus: "completed" }), false)
  assert.equal(isPaidOrder(null), false)
  assert.equal(isCompletedPaidOrder({ paymentStatus: "paid", orderStatus: "completed" }), true)
  assert.equal(isCompletedPaidOrder({ paymentStatus: "paid", orderStatus: "pending" }), false)
})

test("formatBytes renders readable sizes", () => {
  assert.equal(formatBytes(0), "0 KB")
  assert.equal(formatBytes(-10), "0 KB")
  assert.equal(formatBytes(1024), "1 KB")
  assert.equal(formatBytes(1024 * 1024 * 1.5), "1.5 MB")
  assert.equal(formatBytes(1024 * 1024 * 1024 * 2), "2.00 GB")
})

test("month helpers build a contiguous UTC month window", () => {
  const now = new Date("2026-03-15T12:00:00.000Z")
  const months = lastMonths(4, now)
  assert.deepEqual(
    months.map((m) => m.key),
    ["2025-12", "2026-01", "2026-02", "2026-03"]
  )
  assert.deepEqual(
    months.map((m) => m.label),
    ["Dec", "Jan", "Feb", "Mar"]
  )
  assert.equal(monthKey("2026-07-04T00:00:00.000Z"), "2026-07")
  assert.equal(firstDayMonthsAgo(3, now).toISOString(), "2026-01-01T00:00:00.000Z")
})

test("AppError carries status, code, details and operational flag", () => {
  const error = new AppError(403, "Forbidden", "FORBIDDEN", { field: "role" })
  assert.ok(error instanceof Error)
  assert.equal(error.name, "AppError")
  assert.equal(error.status, 403)
  assert.equal(error.code, "FORBIDDEN")
  assert.deepEqual(error.details, { field: "role" })
  assert.equal(error.isOperational, true)
})
