import test from "node:test"
import assert from "node:assert/strict"

import { publicUser, sellerApplicationDto } from "../utils/serializers.js"

test("sellerApplicationDto ignores missing, legacy 'null' string and junk values", () => {
  assert.equal(sellerApplicationDto(null), null)
  assert.equal(sellerApplicationDto(undefined), null)
  assert.equal(sellerApplicationDto("null"), null)
  assert.equal(sellerApplicationDto({}), null)
  assert.equal(sellerApplicationDto({ status: "" }), null)
  assert.equal(sellerApplicationDto({ status: "bogus" }), null)
})

test("sellerApplicationDto maps a real pending application", () => {
  const dto = sellerApplicationDto({
    storeName: "Northstar Studio",
    storeDescription: "UI kits and templates for indie makers.",
    status: "pending",
    submittedAt: new Date("2026-01-02T03:04:05.000Z"),
    reviewedAt: null,
    reviewedBy: null,
    rejectionReason: "",
  })
  assert.deepEqual(dto, {
    storeName: "Northstar Studio",
    storeDescription: "UI kits and templates for indie makers.",
    status: "pending",
    submittedAt: "2026-01-02T03:04:05.000Z",
    reviewedAt: null,
    reviewedBy: null,
    rejectionReason: "",
  })
})

test("publicUser treats a legacy 'null' string as no seller application", () => {
  const user = publicUser({
    _id: "6b3491017969b126f9b141cb",
    name: "Legacy Buyer",
    email: "legacy@example.com",
    role: "buyer",
    sellerApplication: "null",
  })
  assert.equal(user.sellerApplication, null)
  assert.equal(user.role, "buyer")
})
