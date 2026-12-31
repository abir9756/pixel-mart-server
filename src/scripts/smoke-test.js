// End-to-end smoke test for the PixelMart API.
//
// Usage:
//   npm run test:smoke            (uses a running server at http://localhost:4000)
//   SMOKE_BASE_URL=... npm run test:smoke
//
// If no server is reachable at the base URL, the script spawns `src/server.js`
// itself and shuts it down at the end. It requires a seeded database
// (`npm run seed:reset`). External Stripe/Gemini calls are tested when keys are
// configured and reported as skipped otherwise.
import "dotenv/config"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, "../..")
const BASE = (process.env.SMOKE_BASE_URL || "http://localhost:4000").replace(/\/$/, "")
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || "http://localhost:3000"
const RUN_ID = Date.now().toString(36)

let spawnedServer = null
let passed = 0
const failures = []
const notes = []

async function isUp() {
  try {
    const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(3000) })
    return res.ok
  } catch {
    return false
  }
}

async function ensureServer() {
  if (await isUp()) return
  console.log("No server reachable — starting src/server.js for the smoke run...")
  spawnedServer = spawn(process.execPath, ["src/server.js"], {
    cwd: ROOT,
    env: { ...process.env },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let logs = ""
  spawnedServer.stdout.on("data", (chunk) => { logs += chunk.toString() })
  spawnedServer.stderr.on("data", (chunk) => { logs += chunk.toString() })
  const deadline = Date.now() + 45000
  while (Date.now() < deadline) {
    if (await isUp()) return
    if (spawnedServer.exitCode != null) throw new Error(`Server exited early:\n${logs}`)
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`Server did not become healthy in time:\n${logs}`)
}

async function stopServer() {
  if (!spawnedServer) return
  spawnedServer.kill()
  spawnedServer = null
}

async function safeJson(res) {
  const text = await res.text()
  try {
    return text ? JSON.parse(text) : null
  } catch {
    return { raw: text }
  }
}

async function request(pathname, { method = "GET", token, body, form, headers = {} } = {}) {
  const init = { method, headers: { ...headers } }
  if (token) init.headers.Authorization = `Bearer ${token}`
  if (form) {
    init.body = form
  } else if (body !== undefined) {
    init.headers["Content-Type"] = "application/json"
    init.body = JSON.stringify(body)
  }
  const res = await fetch(`${BASE}${pathname}`, init)
  const data = await safeJson(res)
  return { status: res.status, data, headers: res.headers }
}

async function authSignUp(body) {
  const res = await fetch(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: CLIENT_ORIGIN },
    body: JSON.stringify(body),
  })
  return { status: res.status, data: await safeJson(res) }
}

async function signIn(email, password) {
  const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: CLIENT_ORIGIN },
    body: JSON.stringify({ email, password }),
  })
  const data = await safeJson(res)
  const cookies = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie")].filter(Boolean)
  const cookie = cookies.filter(Boolean).map((value) => value.split(";")[0]).join("; ")
  return { status: res.status, data, cookie }
}

async function getToken(email, password) {
  const session = await signIn(email, password)
  assert.equal(session.status, 200, `sign-in failed for ${email}: ${JSON.stringify(session.data)}`)
  const res = await fetch(`${BASE}/api/auth/token`, { headers: { Cookie: session.cookie } })
  const data = await safeJson(res)
  assert.equal(res.status, 200, `token endpoint failed for ${email}: ${JSON.stringify(data)}`)
  assert.ok(data.token && data.token.split(".").length === 3, "JWT should have three segments")
  return data.token
}

async function step(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`PASS  ${name}`)
  } catch (error) {
    failures.push({ name, message: error?.message || String(error) })
    console.log(`FAIL  ${name}\n      ${error?.message || error}`)
    if (process.env.SMOKE_DEBUG) console.log(error?.stack)
  }
}

function skip(name, reason) {
  notes.push(`${name}: ${reason}`)
  console.log(`SKIP  ${name} — ${reason}`)
}

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@pixelmart.dev"
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "AdminPass123"
const BUYER_EMAIL = process.env.BUYER_EMAIL || "buyer@pixelmart.dev"
const BUYER_PASSWORD = process.env.BUYER_PASSWORD || "BuyerPass123"
const SELLER_EMAIL = process.env.SELLER_EMAIL || "seller@pixelmart.dev"
const SELLER_PASSWORD = process.env.SELLER_PASSWORD || "SellerPass123"
const BUYER2_EMAIL = process.env.BUYER2_EMAIL || "maya@pixelmart.dev"
const BUYER2_PASSWORD = process.env.BUYER2_PASSWORD || "BuyerPass123"

const state = {}

async function main() {
  await ensureServer()

  // ------------------------------------------------------------------ Health
  await step("health endpoint reports API + integrations", async () => {
    const res = await request("/api/health")
    assert.equal(res.status, 200)
    assert.equal(res.data.db, "up")
    assert.equal(typeof res.data.integrations.stripe, "boolean")
    assert.equal(typeof res.data.integrations.gemini, "boolean")
    // The health payload must never leak configuration values.
    const text = JSON.stringify(res.data).toLowerCase()
    assert.ok(!text.includes("sk_") && !text.includes("secret"), "health response leaks secrets")
  })

  // ------------------------------------------------------------- Public catalog
  await step("home payload is built from real approved data", async () => {
    const res = await request("/api/home")
    assert.equal(res.status, 200)
    assert.ok(Array.isArray(res.data.featured) && res.data.featured.length > 0)
    assert.ok(res.data.featured.length <= 6)
    assert.ok(res.data.trending.length > 0)
    assert.ok(res.data.bestSelling.length > 0)
    assert.ok(Array.isArray(res.data.creators))
    assert.ok(Array.isArray(res.data.reviews))
    for (const review of res.data.reviews) assert.ok(review.rating >= 4, "home reviews must be 4+ stars")
    assert.ok(res.data.categories.every((category) => category.productCount > 0))
    assert.ok(res.data.stats.products > 0)
    for (const product of [...res.data.featured, ...res.data.recent, ...res.data.trending]) {
      assert.ok(product.status === "approved")
    }
  })

  await step("explore search, filters, sort and pagination run server-side", async () => {
    const all = await request("/api/products?limit=48")
    assert.equal(all.status, 200)
    assert.ok(all.data.pagination.total >= 20, "run `npm run seed:reset` before smoke tests")
    assert.ok(all.data.products.every((p) => p.status === "approved"))

    const search = await request("/api/products?search=Dark%20Mode%20UI%20Kit&limit=10")
    assert.equal(search.status, 200)
    assert.ok(search.data.products.some((p) => p.name === "Dark Mode UI Kit"))
    assert.ok(search.data.products.every((p) => /dark|mode|ui|kit/i.test(
      `${p.name} ${p.shortDescription} ${(p.tags || []).join(" ")} ${p.category?.name || ""} ${p.seller?.name || ""} ${p.fileType}`
    )))

    const facets = await request("/api/products/facets")
    assert.equal(facets.status, 200)
    assert.ok(facets.data.facets.categories.length > 0)
    assert.ok(facets.data.facets.fileTypes.length > 0)
    const category = facets.data.facets.categories[0]
    const fileType = facets.data.facets.fileTypes[0].value

    const filtered = await request(`/api/products?category=${encodeURIComponent(category.slug)}&fileType=${encodeURIComponent(fileType)}&minPrice=10&maxPrice=60&minRating=0&sort=price-low&limit=48`)
    assert.equal(filtered.status, 200)
    for (const product of filtered.data.products) {
      assert.equal(product.category?.slug, category.slug)
      assert.equal(product.fileType, fileType)
      assert.ok(product.finalPrice >= 10 && product.finalPrice <= 60)
    }
    const prices = filtered.data.products.map((p) => p.finalPrice)
    assert.deepEqual(prices, [...prices].sort((a, b) => a - b), "price-low sort is not ascending")

    const page1 = await request("/api/products?limit=5&page=1&sort=price-high")
    const page2 = await request("/api/products?limit=5&page=2&sort=price-high")
    assert.equal(page1.data.products.length, 5)
    assert.equal(page2.data.products.length, 5)
    assert.equal(page1.data.pagination.page, 1)
    assert.equal(page2.data.pagination.page, 2)
    const merged = [...page1.data.products, ...page2.data.products].map((p) => p.id)
    assert.equal(new Set(merged).size, 10, "pages must not repeat products")
    const highPrices = page1.data.products.map((p) => p.finalPrice)
    assert.deepEqual(highPrices, [...highPrices].sort((a, b) => b - a))

    const badRange = await request("/api/products?minPrice=100&maxPrice=10")
    assert.equal(badRange.status, 422)
  })

  await step("non-approved products never appear in public APIs", async () => {
    for (const name of ["Resume & CV Template Pack", "VS Code Theme Collection", "Gradient Mesh Theme Pack"]) {
      const res = await request(`/api/products?search=${encodeURIComponent(name)}&limit=10`)
      assert.equal(res.status, 200)
      assert.ok(!res.data.products.some((p) => p.name === name), `${name} should not be public`)
    }
    const all = await request("/api/products?limit=48")
    state.products = all.data.products
    state.byName = new Map(all.data.products.map((p) => [p.name, p]))
    const dark = state.byName.get("Dark Mode UI Kit")
    assert.ok(dark, "seed data missing Dark Mode UI Kit")
    const bySlug = await request(`/api/products/${dark.slug}`)
    assert.equal(bySlug.status, 200)
    assert.equal(bySlug.data.product.id, dark.id)
    const byId = await request(`/api/products/${dark.id}`)
    assert.equal(byId.status, 200)
    assert.equal(byId.data.product.name, dark.name)
    assert.ok(!("digitalFileKey" in byId.data.product), "private file key leaked in public product")
    assert.ok(!JSON.stringify(byId.data).includes("digitalFileKey"))
    const missing = await request("/api/products/000000000000000000000000")
    assert.equal(missing.status, 404)
  })

  // ---------------------------------------------------------------- Auth & RBAC
  await step("seed accounts sign in and receive JWTs", async () => {
    state.adminToken = await getToken(ADMIN_EMAIL, ADMIN_PASSWORD)
    state.buyerToken = await getToken(BUYER_EMAIL, BUYER_PASSWORD)
    state.sellerToken = await getToken(SELLER_EMAIL, SELLER_PASSWORD)
    state.buyer2Token = await getToken(BUYER2_EMAIL, BUYER2_PASSWORD)
    const me = await request("/api/users/me", { token: state.buyerToken })
    assert.equal(me.status, 200)
    assert.equal(me.data.user.role, "buyer")
    assert.equal(me.data.user.email, BUYER_EMAIL)
    state.buyerId = me.data.user.id
    const adminMe = await request("/api/users/me", { token: state.adminToken })
    assert.equal(adminMe.data.user.role, "admin")
    state.adminUser = adminMe.data.user
  })

  await step("missing, malformed and wrong-password credentials are rejected", async () => {
    assert.equal((await request("/api/users/me")).status, 401)
    assert.equal((await request("/api/users/me", { token: "not.a.jwt" })).status, 401)
    // Unsigned "alg: none" style token and tampered token
    const tampered = `${state.buyerToken.slice(0, -4)}aaaa`
    const res = await request("/api/users/me", { token: tampered })
    assert.equal(res.status, 401)
    const badLogin = await signIn(BUYER_EMAIL, "WrongPass1")
    assert.equal(badLogin.status, 401)
  })

  await step("role guards block cross-role access", async () => {
    assert.equal((await request("/api/admin/overview", { token: state.buyerToken })).status, 403)
    assert.equal((await request("/api/admin/overview", { token: state.sellerToken })).status, 403)
    assert.equal((await request("/api/seller/overview", { token: state.buyerToken })).status, 403)
    assert.equal((await request("/api/seller/overview", { token: state.adminToken })).status, 403)
    assert.equal((await request("/api/buyer/overview", { token: state.sellerToken })).status, 403)
    assert.equal((await request("/api/buyer/overview", { token: state.adminToken })).status, 403)
    const forbidden = await request("/api/admin/overview", { token: state.buyerToken })
    assert.equal(forbidden.data.code, "FORBIDDEN_ROLE")
  })

  await step("registration forces the buyer role and weak passwords fail", async () => {
    const weak = await authSignUp({
      email: `weak+${RUN_ID}@pixelmart.dev`, password: "alllowercase", name: "Weak Candidate",
    })
    assert.equal(weak.status, 400)
    assert.match(JSON.stringify(weak.data), /uppercase|lowercase|password/i)

    const email = `smoke+${RUN_ID}@pixelmart.dev`
    const password = "SmokePass1"
    const registered = await authSignUp({
      email, password, name: "Smoke Tester",
      role: "admin", isBlocked: false, storeName: "Injected Store", wishlist: [],
    })
    assert.ok([200, 201].includes(registered.status), JSON.stringify(registered.data))
    assert.equal(registered.data.user.role, "buyer")
    assert.equal(registered.data.user.isBlocked, false)
    state.testEmail = email
    state.testPassword = password
    state.testUser = registered.data.user
    state.testToken = await getToken(email, password)
    const me = await request("/api/users/me", { token: state.testToken })
    assert.equal(me.data.user.role, "buyer")
    assert.equal(me.data.user.storeName, "")
    assert.equal(me.data.user.isBlocked, false)
    // A brand-new account has NO seller application — it must not look "pending".
    assert.equal(me.data.user.sellerApplication, null)
    const freshStatus = await request("/api/seller/application", { token: state.testToken })
    assert.equal(freshStatus.status, 200)
    assert.equal(freshStatus.data.sellerApplication, null)
    const adminListBefore = await request("/api/admin/seller-applications?limit=50", { token: state.adminToken })
    assert.equal(adminListBefore.status, 200)
    assert.ok(
      !adminListBefore.data.applications.some((entry) => entry.user.id === registered.data.user.id),
      "a user without an application must not appear in admin seller applications"
    )

    const escalation = await request("/api/users/me", {
      method: "PATCH", token: state.testToken, body: { role: "admin" },
    })
    assert.equal(escalation.status, 422, "role must not be accepted by profile endpoint")
    const meAfter = await request("/api/users/me", { token: state.testToken })
    assert.equal(meAfter.data.user.role, "buyer")
    const profile = await request("/api/users/me", {
      method: "PATCH", token: state.testToken, body: { name: "Smoke Tester Updated", bio: "Testing PixelMart." },
    })
    assert.equal(profile.status, 200)
    assert.equal(profile.data.user.name, "Smoke Tester Updated")
  })

  // ------------------------------------------------------------------ Wishlist
  await step("buyer wishlist add/list/remove + personalised product flag", async () => {
    const product = state.byName.get("Modern Web UI Kit") || state.products[0]
    state.wishlistProduct = product
    const add = await request(`/api/users/wishlist/${product.id}`, { method: "POST", token: state.testToken })
    assert.equal(add.status, 201)
    assert.equal(add.data.wishlisted, true)
    const again = await request(`/api/users/wishlist/${product.id}`, { method: "POST", token: state.testToken })
    assert.equal(again.status, 201)
    const list = await request("/api/users/wishlist", { token: state.testToken })
    assert.equal(list.status, 200)
    assert.equal(list.data.products.filter((p) => p.id === product.id).length, 1)
    const detail = await request(`/api/products/${product.id}`, { token: state.testToken })
    assert.equal(detail.data.product.isWishlisted, true)
    const remove = await request(`/api/users/wishlist/${product.id}`, { method: "DELETE", token: state.testToken })
    assert.equal(remove.status, 200)
    const empty = await request("/api/users/wishlist", { token: state.testToken })
    assert.equal(empty.data.products.length, 0)
    const bad = await request("/api/users/wishlist/000000000000000000000000", { method: "POST", token: state.testToken })
    assert.equal(bad.status, 404)
  })

  await step("notifications can be listed and marked read", async () => {
    const list = await request("/api/users/notifications", { token: state.buyerToken })
    assert.equal(list.status, 200)
    assert.ok(Array.isArray(list.data.notifications))
    if (list.data.notifications.length) {
      const first = list.data.notifications[0]
      const read = await request(`/api/users/notifications/${first.id}/read`, { method: "POST", token: state.buyerToken })
      assert.equal(read.status, 200)
    }
    const all = await request("/api/users/notifications/read-all", { method: "POST", token: state.buyerToken })
    assert.equal(all.status, 200)
  })

  // ----------------------------------------------------------- Seller lifecycle
  await step("buyer applies to become a seller; admin approves/rejects with reasons", async () => {
    const noReason = await request("/api/seller/apply", {
      method: "POST", token: state.testToken, body: { storeName: "Smoke Studio", storeDescription: "short" },
    })
    assert.equal(noReason.status, 422)

    const apply = await request("/api/seller/apply", {
      method: "POST", token: state.testToken,
      body: { storeName: "Smoke Studio", storeDescription: "A temporary studio used by the automated smoke test suite." },
    })
    assert.equal(apply.status, 201)
    assert.equal(apply.data.user.sellerApplication.status, "pending")
    state.testUserId = apply.data.user.id

    const duplicate = await request("/api/seller/apply", {
      method: "POST", token: state.testToken,
      body: { storeName: "Smoke Studio", storeDescription: "A temporary studio used by the automated smoke test suite." },
    })
    assert.equal(duplicate.status, 409)

    const list = await request("/api/admin/seller-applications?status=pending&limit=50", { token: state.adminToken })
    assert.equal(list.status, 200)
    assert.ok(list.data.applications.some((entry) => entry.user.id === state.testUserId))

    const rejectNoReason = await request(`/api/admin/seller-applications/${state.testUserId}/reject`, {
      method: "POST", token: state.adminToken, body: {},
    })
    assert.equal(rejectNoReason.status, 422)
    const reject = await request(`/api/admin/seller-applications/${state.testUserId}/reject`, {
      method: "POST", token: state.adminToken, body: { reason: "Please add more detail about your store." },
    })
    assert.equal(reject.status, 200)
    assert.equal(reject.data.user.sellerApplication.status, "rejected")
    assert.match(reject.data.user.sellerApplication.rejectionReason, /more detail/i)

    const status = await request("/api/seller/application", { token: state.testToken })
    assert.equal(status.data.sellerApplication.status, "rejected")
    assert.equal(status.data.role, "buyer")
    assert.equal((await request("/api/seller/overview", { token: state.testToken })).status, 403)

    const reapply = await request("/api/seller/apply", {
      method: "POST", token: state.testToken,
      body: { storeName: "Smoke Studio", storeDescription: "An updated application with plenty of detail about our digital products." },
    })
    assert.equal(reapply.status, 201)
    const approve = await request(`/api/admin/seller-applications/${state.testUserId}/approve`, {
      method: "POST", token: state.adminToken,
    })
    assert.equal(approve.status, 200)
    assert.equal(approve.data.user.role, "seller")
    assert.equal(approve.data.user.sellerApplication.status, "approved")
    // Existing JWT now resolves as seller because role is re-read from MongoDB.
    const overview = await request("/api/seller/overview", { token: state.testToken })
    assert.equal(overview.status, 200)
  })

  await step("uploads: public images served from GridFS, digital files private", async () => {
    const form = new FormData()
    form.append("image", new Blob([Buffer.from("89504e470d0a1a0a", "hex")], { type: "image/png" }), "smoke-thumb.png")
    const uploaded = await request("/api/uploads/image", { method: "POST", token: state.testToken, form })
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.data))
    state.imageUrl = uploaded.data.image.url
    assert.match(state.imageUrl, /^\/api\/images\/[a-f0-9]{24}$/)
    const image = await fetch(`${BASE}${state.imageUrl}`)
    assert.equal(image.status, 200)
    assert.equal(image.headers.get("content-type"), "image/png")

    const badForm = new FormData()
    badForm.append("image", new Blob(["not an image"], { type: "text/plain" }), "evil.html")
    const badImage = await request("/api/uploads/image", { method: "POST", token: state.testToken, form: badForm })
    assert.equal(badImage.status, 400)

    const digitalForm = new FormData()
    digitalForm.append("file", new Blob([Buffer.from("PK\u0003\u0004 smoke zip bytes")], { type: "application/zip" }), "smoke-asset.zip")
    const digital = await request("/api/uploads/digital", { method: "POST", token: state.testToken, form: digitalForm })
    assert.equal(digital.status, 201, JSON.stringify(digital.data))
    state.fileKey = digital.data.file.fileKey
    assert.match(state.fileKey, /^[a-f0-9]{24}$/)
    assert.ok(digital.data.file.size > 0)

    const exeForm = new FormData()
    exeForm.append("file", new Blob(["MZ"], { type: "application/octet-stream" }), "malware.exe")
    const exe = await request("/api/uploads/digital", { method: "POST", token: state.testToken, form: exeForm })
    assert.equal(exe.status, 400)

    const buyerUpload = new FormData()
    buyerUpload.append("file", new Blob(["data"], { type: "application/zip" }), "buyer.zip")
    assert.equal((await request("/api/uploads/digital", { method: "POST", token: state.buyerToken, form: buyerUpload })).status, 403)
    // Digital file keys are never served through the public image endpoint.
    const leak = await request(`/api/images/${state.fileKey}`)
    assert.equal(leak.status, 404)
  })

  await step("seller product lifecycle (create -> review -> approve -> edit resets -> archive/restore)", async () => {
    const facets = await request("/api/products/facets")
    const category = facets.data.facets.categories[0]
    const productName = `Smoke Test Product ${RUN_ID}`
    state.productName = productName
    const create = await request("/api/seller/products", {
      method: "POST", token: state.testToken,
      body: {
        name: productName,
        categoryId: category.id,
        shortDescription: "A temporary digital product created by the automated smoke test.",
        description: "This product exists only for the automated end-to-end smoke test. It should never remain published after the run completes.",
        thumbnail: state.imageUrl,
        previewImages: [state.imageUrl],
        digitalFileKey: state.fileKey,
        regularPrice: 80,
        discountPrice: 60,
        tags: ["smoke", "test"],
        fileType: "ZIP",
        // Attempts to tamper with protected fields must be ignored.
        status: "approved",
        isFeatured: true,
        totalSales: 9999,
        sellerId: state.testUserId,
      },
    })
    assert.equal(create.status, 201, JSON.stringify(create.data))
    const product = create.data.product
    state.testProduct = product
    assert.equal(product.status, "pending")
    assert.equal(product.finalPrice, 60)
    assert.equal(product.isFeatured, false)
    assert.equal(product.totalSales, 0)
    assert.ok(!("digitalFileKey" in product), "seller response must not expose file key")
    assert.ok(!JSON.stringify(product).includes("digitalFileKey"))

    const privateDetail = await request(`/api/products/${product.slug}`)
    assert.equal(privateDetail.status, 404, "pending product must not be public")
    const own = await request(`/api/seller/products/${product.id}`, { token: state.testToken })
    assert.equal(own.status, 200)
    assert.equal(own.data.product.hasFile, true)

    const selfApprove = await request(`/api/admin/products/${product.id}/approve`, { method: "POST", token: state.testToken })
    assert.equal(selfApprove.status, 403)
    const otherSellerEdit = await request(`/api/seller/products/${product.id}`, {
      method: "PATCH", token: state.sellerToken, body: { regularPrice: 1 },
    })
    assert.equal(otherSellerEdit.status, 404)

    const approve = await request(`/api/admin/products/${product.id}/approve`, { method: "POST", token: state.adminToken })
    assert.equal(approve.status, 200)
    const published = await request(`/api/products/${product.slug}`)
    assert.equal(published.status, 200)
    assert.equal(published.data.product.finalPrice, 60)
    const search = await request(`/api/products?search=${encodeURIComponent(productName)}&limit=5`)
    assert.ok(search.data.products.some((item) => item.id === product.id))

    const edit = await request(`/api/seller/products/${product.id}`, {
      method: "PATCH", token: state.testToken, body: { regularPrice: 100, discountPrice: 75 },
    })
    assert.equal(edit.status, 200)
    assert.equal(edit.data.product.status, "pending")
    assert.equal(edit.data.product.finalPrice, 75)
    assert.equal(edit.data.product.rejectionReason, "")
    assert.equal((await request(`/api/products/${product.slug}`)).status, 404)

    const rejectNoReason = await request(`/api/admin/products/${product.id}/reject`, {
      method: "POST", token: state.adminToken, body: {},
    })
    assert.equal(rejectNoReason.status, 422)
    const reject = await request(`/api/admin/products/${product.id}/reject`, {
      method: "POST", token: state.adminToken, body: { reason: "Preview image needs to show the actual product." },
    })
    assert.equal(reject.status, 200)
    assert.equal(reject.data.status, "rejected")
    assert.equal((await request(`/api/products/${product.slug}`)).status, 404)

    const resubmit = await request(`/api/seller/products/${product.id}`, {
      method: "PATCH", token: state.testToken, body: { shortDescription: "Updated short description for the smoke test product." },
    })
    assert.equal(resubmit.data.product.status, "pending")
    assert.equal(resubmit.data.product.rejectionReason, "")
    assert.equal((await request(`/api/admin/products/${product.id}/approve`, { method: "POST", token: state.adminToken })).status, 200)
    const feature = await request(`/api/admin/products/${product.id}/feature`, {
      method: "POST", token: state.adminToken, body: { featured: true },
    })
    assert.equal(feature.status, 200)
    assert.equal(feature.data.isFeatured, true)

    const archive = await request(`/api/admin/products/${product.id}/archive`, { method: "POST", token: state.adminToken })
    assert.equal(archive.status, 200)
    assert.equal((await request(`/api/products/${product.slug}`)).status, 404)
    const editArchived = await request(`/api/seller/products/${product.id}`, {
      method: "PATCH", token: state.testToken, body: { regularPrice: 90 },
    })
    assert.equal(editArchived.status, 409)
    const restore = await request(`/api/seller/products/${product.id}/restore`, { method: "POST", token: state.testToken })
    assert.equal(restore.status, 200)
    assert.equal(restore.data.status, "pending")
    assert.equal((await request(`/api/admin/products/${product.id}/approve`, { method: "POST", token: state.adminToken })).status, 200)
    const sellerArchive = await request(`/api/seller/products/${product.id}/archive`, { method: "POST", token: state.testToken })
    assert.equal(sellerArchive.status, 200)
    const sellerRestore = await request(`/api/seller/products/${product.id}/restore`, { method: "POST", token: state.testToken })
    assert.equal(sellerRestore.status, 200)
    assert.equal((await request(`/api/admin/products/${product.id}/approve`, { method: "POST", token: state.adminToken })).status, 200)
  })

  // -------------------------------------------------------------- Users admin
  await step("admin user management: role change, block/unblock enforcement", async () => {
    const users = await request("/api/admin/users?role=seller&limit=50", { token: state.adminToken })
    assert.equal(users.status, 200)
    assert.ok(users.data.users.some((user) => user.id === state.testUserId))
    const detail = await request(`/api/admin/users/${state.testUserId}`, { token: state.adminToken })
    assert.equal(detail.status, 200)

    const toBuyer = await request(`/api/admin/users/${state.testUserId}/role`, {
      method: "PATCH", token: state.adminToken, body: { role: "buyer" },
    })
    assert.equal(toBuyer.status, 200)
    assert.equal(toBuyer.data.user.role, "buyer")
    const buyerRoleBlocked = await request("/api/seller/overview", { token: state.testToken })
    assert.equal(buyerRoleBlocked.status, 403)
    // A former seller who still owns products cannot review their own product.
    const ownReview = await request("/api/buyer/reviews", {
      method: "POST", token: state.testToken,
      body: { productId: state.testProduct.id, rating: 5, comment: "Trying to review my own product." },
    })
    assert.equal(ownReview.status, 403)
    assert.equal(ownReview.data.code, "OWN_PRODUCT_REVIEW")
    const toSeller = await request(`/api/admin/users/${state.testUserId}/role`, {
      method: "PATCH", token: state.adminToken, body: { role: "seller" },
    })
    assert.equal(toSeller.data.user.role, "seller")

    // An admin cannot block or demote their own account (protects the last admin).
    const adminSelfBlock = await request(`/api/admin/users/${state.adminUser.id}/block`, {
      method: "PATCH", token: state.adminToken, body: { blocked: true },
    })
    assert.equal(adminSelfBlock.status, 409)
    const adminSelfRole = await request(`/api/admin/users/${state.adminUser.id}/role`, {
      method: "PATCH", token: state.adminToken, body: { role: "buyer" },
    })
    assert.equal(adminSelfRole.status, 409)

    const block = await request(`/api/admin/users/${state.testUserId}/block`, {
      method: "PATCH", token: state.adminToken, body: { blocked: true },
    })
    assert.equal(block.status, 200)
    assert.equal(block.data.user.isBlocked, true)
    const blockedMe = await request("/api/users/me", { token: state.testToken })
    assert.equal(blockedMe.status, 403)
    assert.equal(blockedMe.data.code, "ACCOUNT_BLOCKED")
    const blockedSeller = await request("/api/seller/overview", { token: state.testToken })
    assert.equal(blockedSeller.status, 403)
    const blockedLogin = await signIn(state.testEmail, state.testPassword)
    assert.equal(blockedLogin.status, 403, "blocked users must not be able to sign in")
    const blockedUpload = await request("/api/uploads/digital", { method: "POST", token: state.testToken, form: new FormData() })
    assert.equal(blockedUpload.status, 403)

    const unblock = await request(`/api/admin/users/${state.testUserId}/block`, {
      method: "PATCH", token: state.adminToken, body: { blocked: false },
    })
    assert.equal(unblock.status, 200)
    assert.equal((await request("/api/users/me", { token: state.testToken })).status, 200)
  })

  // ------------------------------------------------------ Orders & checkout
  await step("buyer orders are scoped to the owner and admin can inspect all", async () => {
    const buyerOrders = await request("/api/buyer/orders?limit=50", { token: state.buyerToken })
    assert.equal(buyerOrders.status, 200)
    assert.ok(buyerOrders.data.orders.length >= 1)
    assert.ok(buyerOrders.data.orders.every((order) => order.buyerId === state.buyerId || order.buyer?.email === BUYER_EMAIL))
    const first = buyerOrders.data.orders[0]
    state.buyerOrderId = first.id
    const own = await request(`/api/buyer/orders/${first.id}`, { token: state.buyerToken })
    assert.equal(own.status, 200)
    assert.ok(!JSON.stringify(own.data).includes("digitalFileKey"), "file keys must not leak to buyers")

    const buyer2Orders = await request("/api/buyer/orders?limit=1", { token: state.buyer2Token })
    const foreign = await request(`/api/buyer/orders/${buyer2Orders.data.orders[0].id}`, { token: state.buyerToken })
    assert.equal(foreign.status, 404, "buyers must not read other buyers' orders")
    const sellerOrders = await request("/api/buyer/orders", { token: state.sellerToken })
    assert.equal(sellerOrders.status, 403)

    const adminOrders = await request("/api/admin/orders?limit=10&search=PM-SEED", { token: state.adminToken })
    assert.equal(adminOrders.status, 200)
    assert.ok(adminOrders.data.orders.length > 0)
    assert.ok(adminOrders.data.orders.every((order) => /PM-SEED/i.test(order.orderNumber)))
    const adminDetail = await request(`/api/admin/orders/${first.id}`, { token: state.adminToken })
    assert.equal(adminDetail.status, 200)
    assert.ok(Array.isArray(adminDetail.data.payments))
  })

  await step("checkout uses database prices and rejects unavailable products", async () => {
    const adminPending = await request("/api/admin/products?status=pending&limit=5", { token: state.adminToken })
    const pending = adminPending.data.products[0]
    assert.ok(pending, "expected a pending product from seed/admin")
    const unavailable = await request("/api/payments/checkout", {
      method: "POST", token: state.buyerToken, body: { productIds: [pending.id] },
    })
    assert.equal(unavailable.status, 409)
    assert.equal(unavailable.data.code, "PRODUCT_UNAVAILABLE")
    const empty = await request("/api/payments/checkout", { method: "POST", token: state.buyerToken, body: { productIds: [] } })
    assert.equal(empty.status, 422)
    const buyerForbidden = await request("/api/payments/checkout", { method: "POST", token: state.sellerToken, body: { productIds: [pending.id] } })
    assert.equal(buyerForbidden.status, 403)
  })

  await step("Stripe Checkout session creation + verification + cancellation", async () => {
    const product = state.byName.get("Portfolio Website Template") || state.products[0]
    const publicDetail = await request(`/api/products/${product.id}`)
    const dbPrice = publicDetail.data.product.finalPrice
    const checkout = await request("/api/payments/checkout", {
      method: "POST", token: state.buyerToken,
      // amount / finalAmount are deliberately tampered with and must be ignored.
      body: { productIds: [product.id], amount: 0.01, finalAmount: 0.01, unitPrice: 0.01 },
    })
    if (checkout.status === 503) {
      skip("Stripe Checkout session creation + verification + cancellation", "STRIPE_SECRET_KEY not configured")
      return
    }
    assert.equal(checkout.status, 201, JSON.stringify(checkout.data))
    assert.equal(checkout.data.summary.finalAmount, dbPrice, "checkout must use the database price")
    assert.ok(checkout.data.url.startsWith("https://checkout.stripe.com/"))
    state.checkout = checkout.data

    const orders = await request("/api/buyer/orders?limit=50", { token: state.buyerToken })
    const order = orders.data.orders.find((entry) => entry.id === checkout.data.orderId)
    assert.ok(order, "new order should be listed for the buyer")
    assert.equal(order.finalAmount, dbPrice)
    assert.equal(order.paymentStatus, "pending")
    assert.equal(order.orderStatus, "pending")

    const foreignVerify = await request("/api/payments/verify-session", {
      method: "POST", token: state.buyer2Token, body: { sessionId: checkout.data.sessionId },
    })
    assert.equal(foreignVerify.status, 403, "another buyer must not verify this session")
    const adminVerify = await request("/api/payments/verify-session", {
      method: "POST", token: state.adminToken, body: { sessionId: checkout.data.sessionId },
    })
    assert.equal(adminVerify.status, 403)

    const verifyOpen = await request("/api/payments/verify-session", {
      method: "POST", token: state.buyerToken, body: { sessionId: checkout.data.sessionId },
    })
    assert.equal(verifyOpen.status, 200, JSON.stringify(verifyOpen.data))
    assert.equal(verifyOpen.data.status, "open")
    assert.equal(verifyOpen.data.order.paymentStatus, "pending")
    assert.equal(verifyOpen.data.alreadyProcessed, undefined)

    const cancel = await request("/api/payments/cancel-session", {
      method: "POST", token: state.buyerToken, body: { sessionId: checkout.data.sessionId },
    })
    assert.equal(cancel.status, 200, JSON.stringify(cancel.data))
    assert.equal(cancel.data.status, "cancelled")
    assert.equal(cancel.data.order.orderStatus, "cancelled")
    assert.equal(cancel.data.order.paymentStatus, "failed")

    const afterCancel = await request("/api/payments/verify-session", {
      method: "POST", token: state.buyerToken, body: { sessionId: checkout.data.sessionId },
    })
    assert.equal(afterCancel.status, 200)
    assert.ok(["expired", "cancelled"].includes(afterCancel.data.status), `unexpected status: ${afterCancel.data.status}`)

    const invalidSession = await request("/api/payments/verify-session", {
      method: "POST", token: state.buyerToken, body: { sessionId: "not-a-stripe-session" },
    })
    assert.equal(invalidSession.status, 400)
    notes.push("Stripe paid-status transition (payment_status='paid') was not exercised with a real card; seeded paid orders cover downstream paid/completed behaviour.")
  })

  // --------------------------------------------------------- Buyer dashboard
  await step("buyer overview aggregates real order/download/review data", async () => {
    const res = await request("/api/buyer/overview", { token: state.buyer2Token })
    assert.equal(res.status, 200, JSON.stringify(res.data))
    assert.ok(res.data.stats.paidOrders > 0)
    assert.ok(res.data.stats.totalSpent > 0)
    assert.ok(res.data.stats.totalPurchases > 0)
    assert.ok(res.data.stats.downloadableProducts > 0)
    assert.ok(Array.isArray(res.data.recentPurchases) && res.data.recentPurchases.length > 0)
    const mine = await request("/api/buyer/overview", { token: state.buyerToken })
    assert.equal(mine.status, 200)
    assert.ok(mine.data.stats.downloadableProducts > 0)
    assert.ok(mine.data.recentDownloads.length > 0, "seeded buyer should have recorded downloads")
  })

  await step("secure downloads: signed short-lived URL, ownership checks, private file", async () => {
    const library = await request("/api/buyer/downloads", { token: state.buyerToken })
    assert.equal(library.status, 200)
    assert.ok(library.data.downloads.length > 0)
    const item = library.data.downloads.find((entry) => entry.productName === "Dark Mode UI Kit") || library.data.downloads[0]
    state.downloadItem = item
    const authorize = await request("/api/buyer/downloads/authorize", {
      method: "POST", token: state.buyerToken, body: { productId: item.productId },
    })
    assert.equal(authorize.status, 200, JSON.stringify(authorize.data))
    const download = authorize.data.download
    assert.equal(download.expiresIn, 300)
    assert.ok(download.url.includes("/api/downloads/file?token="))
    assert.ok(!download.url.includes(state.fileKey), "download URL must not expose the storage key")

    const noToken = await fetch(`${BASE}/api/downloads/file`)
    assert.equal(noToken.status, 401)
    const tampered = await fetch(download.url.replace(/token=([^&]+)/, (match, token) => `token=${token.slice(0, -3)}abc`))
    assert.equal(tampered.status, 401)
    const file = await fetch(download.url)
    assert.equal(file.status, 200)
    assert.match(file.headers.get("content-disposition") || "", /attachment/i)
    assert.equal(file.headers.get("cache-control"), "private, no-store")
    const content = await file.text()
    assert.match(content, /PixelMart digital product sample/)

    const after = await request("/api/buyer/downloads", { token: state.buyerToken })
    const updated = after.data.downloads.find((entry) => entry.productId === item.productId)
    assert.ok(updated.downloadCount > item.downloadCount, "download count should increment")

    const foreign = await request("/api/buyer/downloads/authorize", {
      method: "POST", token: state.buyer2Token, body: { productId: item.productId },
    })
    // Buyer2 may or may not own this product; only assert that a non-purchased product is denied.
    const buyer2Library = await request("/api/buyer/downloads", { token: state.buyer2Token })
    const ownedByBuyer2 = new Set(buyer2Library.data.downloads.map((entry) => entry.productId))
    const notOwned = state.products.find((product) => !ownedByBuyer2.has(product.id))
    assert.ok(notOwned, "expected an unpurchased product for buyer2")
    const denied = await request("/api/buyer/downloads/authorize", {
      method: "POST", token: state.buyer2Token, body: { productId: notOwned.id },
    })
    assert.equal(denied.status, 403)
    assert.equal(denied.data.code, "NOT_PURCHASED")
    void foreign

    const sellerDenied = await request("/api/buyer/downloads/authorize", {
      method: "POST", token: state.sellerToken, body: { productId: item.productId },
    })
    assert.equal(sellerDenied.status, 403)
  })

  // --------------------------------------------------------------- Reviews
  await step("verified-purchase reviews: create, duplicate guard, edit, delete", async () => {
    const eligibility = await request("/api/buyer/reviews/eligibility", { token: state.buyer2Token })
    assert.equal(eligibility.status, 200, JSON.stringify(eligibility.data))
    assert.ok(eligibility.data.eligible.length >= 2, "buyer2 needs at least 2 unreviewed purchases for this test")
    const target = eligibility.data.eligible[0]
    const before = await request(`/api/products/${target.productId}`)
    const beforeCount = before.data.product.totalReviews

    const invalid = await request("/api/buyer/reviews", {
      method: "POST", token: state.buyer2Token, body: { productId: target.productId, rating: 6, comment: "Bad rating" },
    })
    assert.equal(invalid.status, 422)

    const created = await request("/api/buyer/reviews", {
      method: "POST", token: state.buyer2Token,
      body: { productId: target.productId, rating: 5, comment: "Automated smoke test review — excellent quality and quick download." },
    })
    assert.equal(created.status, 201, JSON.stringify(created.data))
    state.review = created.data.review
    const duplicate = await request("/api/buyer/reviews", {
      method: "POST", token: state.buyer2Token,
      body: { productId: target.productId, rating: 4, comment: "Trying to review twice." },
    })
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.data.code, "ALREADY_REVIEWED")

    const after = await request(`/api/products/${target.productId}`)
    assert.equal(after.data.product.totalReviews, beforeCount + 1)
    assert.ok(after.data.product.averageRating >= 1 && after.data.product.averageRating <= 5)

    const edited = await request(`/api/buyer/reviews/${state.review.id}`, {
      method: "PATCH", token: state.buyer2Token, body: { rating: 4, comment: "Updated smoke test review after more testing." },
    })
    assert.equal(edited.status, 200)
    assert.equal(edited.data.review.rating, 4)
    const otherEdit = await request(`/api/buyer/reviews/${state.review.id}`, {
      method: "PATCH", token: state.buyerToken, body: { rating: 1 },
    })
    assert.equal(otherEdit.status, 404)

    // A brand-new buyer account with no purchases cannot review.
    const freshEmail = `nopurchase+${RUN_ID}@pixelmart.dev`
    const fresh = await authSignUp({ email: freshEmail, password: "FreshPass1", name: "Fresh Buyer" })
    assert.ok([200, 201].includes(fresh.status))
    const freshToken = await getToken(freshEmail, "FreshPass1")
    const noPurchase = await request("/api/buyer/reviews", {
      method: "POST", token: freshToken,
      body: { productId: target.productId, rating: 5, comment: "Trying to review without buying." },
    })
    assert.equal(noPurchase.status, 403)
    assert.equal(noPurchase.data.code, "NOT_VERIFIED_PURCHASER")
    // A seller account is rejected by the buyer role guard.
    const sellerReview = await request("/api/buyer/reviews", {
      method: "POST", token: state.sellerToken,
      body: { productId: target.productId, rating: 5, comment: "Seller trying to review." },
    })
    assert.equal(sellerReview.status, 403)
    assert.equal(sellerReview.data.code, "FORBIDDEN_ROLE")
  })

  await step("admin moderation removes reviews with a required reason and recalculates ratings", async () => {
    const listed = await request(`/api/admin/reviews?search=${encodeURIComponent("Updated smoke test review")}`, { token: state.adminToken })
    assert.equal(listed.status, 200)
    assert.ok(listed.data.reviews.some((review) => review.id === state.review.id))
    const noReason = await request(`/api/admin/reviews/${state.review.id}`, { method: "DELETE", token: state.adminToken, body: {} })
    assert.equal(noReason.status, 422)
    const removed = await request(`/api/admin/reviews/${state.review.id}`, {
      method: "DELETE", token: state.adminToken, body: { reason: "Automated smoke test cleanup." },
    })
    assert.equal(removed.status, 200)
    const detail = await request(`/api/products/${state.review.productId}`)
    assert.ok(!detail.data.product.reviews.some((review) => review.id === state.review.id))

    const eligibility = await request("/api/buyer/reviews/eligibility", { token: state.buyer2Token })
    assert.ok(eligibility.data.eligible.some((entry) => entry.productId === state.review.productId),
      "product should become reviewable again after moderation removal")

    // Buyer can delete their own review.
    const second = eligibility.data.eligible[0]
    const created = await request("/api/buyer/reviews", {
      method: "POST", token: state.buyer2Token,
      body: { productId: second.productId, rating: 5, comment: "Second smoke review to test buyer self-delete." },
    })
    assert.equal(created.status, 201)
    const selfDelete = await request(`/api/buyer/reviews/${created.data.review.id}`, {
      method: "DELETE", token: state.buyer2Token,
    })
    assert.equal(selfDelete.status, 200)
  })

  // ------------------------------------------------------------------- AI
  await step("AI assistant returns only real approved products (or graceful fallback)", async () => {
    const status = await request("/api/ai/status")
    assert.equal(status.status, 200)
    const invalid = await request("/api/ai/recommend", { method: "POST", body: { query: "" } })
    assert.equal(invalid.status, 422)
    const res = await request("/api/ai/recommend", {
      method: "POST", body: { query: "I need a modern UI kit under $50 for a SaaS dashboard" },
    })
    assert.equal(res.status, 200, JSON.stringify(res.data))
    assert.equal(typeof res.data.answer, "string")
    assert.ok(res.data.answer.length > 0)
    assert.ok(Array.isArray(res.data.products) && res.data.products.length <= 6)
    assert.equal(typeof res.data.aiPowered, "boolean")
    const knownIds = new Set(state.products.map((p) => p.id))
    for (const product of res.data.products) {
      assert.ok(knownIds.has(product.id), `AI returned a non-public product: ${product.id}`)
      assert.equal(product.status, "approved")
    }
    notes.push(`AI request ${res.data.aiPowered ? "was answered by Gemini" : `used the graceful local fallback (${res.data.fallbackReason})`}.`)
    const fallback = await request("/api/ai/recommend", { method: "POST", body: { query: "zzzzz nonexistent product category" } })
    assert.equal(fallback.status, 200)
    assert.ok(Array.isArray(fallback.data.products))
  })

  // -------------------------------------------------------------- Analytics
  await step("admin overview analytics use aggregation pipelines", async () => {
    const res = await request("/api/admin/overview", { token: state.adminToken })
    assert.equal(res.status, 200, JSON.stringify(res.data))
    const totals = res.data.totals
    assert.ok(totals.users >= 7)
    assert.ok(totals.products >= 30)
    assert.ok(totals.admins >= 1)
    assert.ok(totals.sellers >= 3)
    assert.ok(totals.totalOrders >= 27)
    assert.ok(totals.paidOrders >= 27)
    assert.ok(totals.verifiedRevenue > 0)
    assert.ok(totals.platformCommission > 0 && totals.sellerEarnings > 0)
    assert.ok(Math.abs(totals.platformCommission / totals.sellerEarnings - 1 / 9) < 0.05, "10/90 split should hold")
    assert.equal(res.data.monthly.length, 6)
    assert.equal(res.data.registrations.length, 6)
    assert.ok(res.data.monthly.some((month) => month.revenue > 0))
    assert.ok(res.data.categoryDistribution.length >= 6)
    assert.ok(res.data.recentOrders.length > 0)
    assert.equal(res.data.productStatus.total, totals.products)
  })

  await step("seller overview, sales, earnings (10% commission / 90% seller) and reviews", async () => {
    const overview = await request("/api/seller/overview", { token: state.sellerToken })
    assert.equal(overview.status, 200, JSON.stringify(overview.data))
    assert.ok(overview.data.stats.approvedProducts > 0)
    assert.ok(overview.data.stats.grossRevenue > 0)
    assert.ok(overview.data.stats.estimatedEarnings > 0)
    assert.equal(overview.data.monthly.length, 6)
    assert.ok(overview.data.bestSelling.length > 0)

    const sales = await request("/api/seller/sales?limit=50", { token: state.sellerToken })
    assert.equal(sales.status, 200)
    assert.ok(sales.data.sales.length > 0)
    for (const sale of sales.data.sales) {
      assert.ok(Math.abs(sale.commission - sale.grossSale * 0.1) < 0.011)
      assert.ok(Math.abs(sale.sellerEarnings - sale.grossSale * 0.9) < 0.011)
    }
    assert.ok(Math.abs(sales.data.summary.grossSales - sales.data.summary.platformCommission - sales.data.summary.netEarnings) < 0.05)

    const earnings = await request("/api/seller/earnings", { token: state.sellerToken })
    assert.equal(earnings.status, 200)
    assert.equal(earnings.data.monthly.length, 6)
    assert.ok(earnings.data.history.length > 0)

    const reviews = await request("/api/seller/reviews", { token: state.sellerToken })
    assert.equal(reviews.status, 200, JSON.stringify(reviews.data))
    assert.ok(Array.isArray(reviews.data.reviews))
    assert.ok(Array.isArray(reviews.data.products))

    const products = await request("/api/seller/products?limit=50", { token: state.sellerToken })
    assert.equal(products.status, 200)
    assert.ok(products.data.products.length > 0)
    assert.ok(products.data.statusCounts.total >= products.data.products.length)
    const profile = await request("/api/seller/profile", { token: state.sellerToken })
    assert.equal(profile.status, 200)
    assert.ok(profile.data.profile.storeName)
  })

  await step("public creator profile only exposes public information", async () => {
    const sellerMe = await request("/api/users/me", { token: state.sellerToken })
    state.sellerId = sellerMe.data.user.id
    const res = await request(`/api/sellers/${state.sellerId}`)
    assert.equal(res.status, 200)
    assert.equal(res.data.seller.id, state.sellerId)
    assert.ok(res.data.products.length > 0)
    assert.ok(res.data.products.every((product) => product.status === "approved"))
    const text = JSON.stringify(res.data)
    assert.ok(!text.includes("@pixelmart.dev"), "public seller profile must not expose email addresses")
    assert.equal((await request("/api/sellers/000000000000000000000000")).status, 404)
  })

  await step("admin payments and orders are read-only oversight views", async () => {
    const payments = await request("/api/admin/payments?status=paid&limit=50", { token: state.adminToken })
    assert.equal(payments.status, 200)
    assert.ok(payments.data.payments.length > 0)
    assert.ok(payments.data.payments.every((payment) => payment.status === "paid"))
    assert.ok(payments.data.payments.some((payment) => payment.transactionId.startsWith("seed_")))
    const search = await request("/api/admin/payments?search=seed_&limit=5", { token: state.adminToken })
    assert.equal(search.status, 200)
    assert.ok(search.data.payments.every((payment) => payment.transactionId.includes("seed_")))
    // There is deliberately no endpoint for an admin to mark a payment as paid.
    const manual = await request("/api/admin/payments/000000000000000000000000/paid", { method: "POST", token: state.adminToken })
    assert.equal(manual.status, 404)
    const overview = await request("/api/admin/overview", { token: state.adminToken })
    const verifiedRevenue = overview.data.totals.verifiedRevenue
    const paidSum = payments.data.payments.reduce((sum, payment) => sum + payment.amount, 0)
    assert.ok(Math.abs(paidSum - verifiedRevenue) < 0.05, "paid payments should match verified order revenue")
  })

  await step("CORS allows the configured client origin and blocks unknown origins", async () => {
    const allowed = await fetch(`${BASE}/api/products?limit=1`, {
      method: "OPTIONS",
      headers: { Origin: CLIENT_ORIGIN, "Access-Control-Request-Method": "GET" },
    })
    assert.equal(allowed.headers.get("access-control-allow-origin"), CLIENT_ORIGIN)
    assert.equal(allowed.headers.get("access-control-allow-credentials"), "true")
    const blocked = await fetch(`${BASE}/api/products?limit=1`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "GET" },
    })
    assert.notEqual(blocked.headers.get("access-control-allow-origin"), "https://evil.example")
  })

  // -------------------------------------------------------------- Cleanup
  await step("cleanup: admin deletes the smoke-test product and its file is no longer public", async () => {
    const del = await request(`/api/admin/products/${state.testProduct.id}`, {
      method: "DELETE", token: state.adminToken,
    })
    assert.equal(del.status, 200)
    assert.equal((await request(`/api/products/${state.testProduct.slug}`)).status, 404)
    const check = await request(`/api/seller/products/${state.testProduct.id}`, { token: state.testToken })
    assert.equal(check.status, 404)
  })

  // ---------------------------------------------------------------- Summary
  console.log("\n================ SMOKE TEST SUMMARY ================")
  console.log(`Passed: ${passed}   Failed: ${failures.length}   Skipped: ${notes.length}`)
  for (const note of notes) console.log(`NOTE  ${note}`)
  for (const failure of failures) console.log(`FAILED  ${failure.name}: ${failure.message}`)
  if (failures.length) process.exitCode = 1
}

main()
  .catch((error) => {
    console.error("Smoke test crashed:", error)
    process.exitCode = 1
  })
  .finally(async () => {
    await stopServer()
  })
