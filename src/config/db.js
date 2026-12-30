// MongoDB connection, collection accessors, GridFS buckets and indexes.
import { MongoClient, GridFSBucket } from "mongodb"

import { env } from "./env.js"

export const COLLECTIONS = {
  users: "users",
  sessions: "sessions",
  accounts: "accounts",
  verifications: "verifications",
  jwks: "jwks",
  categories: "categories",
  products: "products",
  orders: "orders",
  payments: "payments",
  reviews: "reviews",
}

export const BUCKETS = {
  images: "images",
  digitalFiles: "digitalFiles",
}

let client = null
let db = null
const buckets = new Map()

export async function connectDB({ uri = env.mongoUri, dbName = env.dbName } = {}) {
  if (db) return db
  if (!uri) throw new Error("MONGODB_URI is not configured")
  client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 15000,
    maxPoolSize: 20,
  })
  await client.connect()
  db = client.db(dbName)
  await ensureIndexes(db)
  return db
}

export function getClient() {
  if (!client) throw new Error("Database is not connected")
  return client
}

export function getDb() {
  if (!db) throw new Error("Database is not connected")
  return db
}

export function col(name) {
  return getDb().collection(name)
}

export function getBucket(name = BUCKETS.images) {
  if (!buckets.has(name)) {
    buckets.set(name, new GridFSBucket(getDb(), { bucketName: name }))
  }
  return buckets.get(name)
}

export async function closeDB() {
  buckets.clear()
  if (client) await client.close()
  client = null
  db = null
}

// Indexes back the marketplace's public queries and dashboard aggregations.
const INDEX_SPECS = {
  [COLLECTIONS.users]: [
    { key: { email: 1 }, unique: true, name: "email_unique" },
    { key: { role: 1 }, name: "role" },
    { key: { isBlocked: 1 }, name: "isBlocked" },
    { key: { "sellerApplication.status": 1 }, name: "seller_application_status" },
    { key: { createdAt: -1 }, name: "createdAt_desc" },
  ],
  [COLLECTIONS.categories]: [
    { key: { name: 1 }, unique: true, name: "name_unique" },
    { key: { slug: 1 }, unique: true, name: "slug_unique" },
    { key: { isActive: 1 }, name: "isActive" },
  ],
  [COLLECTIONS.products]: [
    { key: { slug: 1 }, unique: true, name: "slug_unique" },
    { key: { status: 1, createdAt: -1 }, name: "status_createdAt" },
    { key: { status: 1, categoryId: 1, finalPrice: 1 }, name: "status_category_price" },
    { key: { status: 1, finalPrice: 1 }, name: "status_price" },
    { key: { status: 1, totalSales: -1 }, name: "status_totalSales" },
    { key: { status: 1, averageRating: -1 }, name: "status_rating" },
    { key: { status: 1, isFeatured: -1, createdAt: -1 }, name: "status_featured" },
    { key: { sellerId: 1, status: 1, createdAt: -1 }, name: "seller_status_createdAt" },
    { key: { fileType: 1 }, name: "fileType" },
    { key: { name: "text", shortDescription: "text", description: "text", tags: "text" }, name: "product_text", default_language: "english" },
  ],
  [COLLECTIONS.orders]: [
    { key: { buyerId: 1, createdAt: -1 }, name: "buyer_createdAt" },
    { key: { orderStatus: 1, paymentStatus: 1 }, name: "status_pair" },
    { key: { paymentStatus: 1, createdAt: -1 }, name: "payment_createdAt" },
    { key: { createdAt: -1 }, name: "createdAt_desc" },
    { key: { "items.sellerId": 1, paymentStatus: 1 }, name: "seller_payment" },
    { key: { stripeSessionId: 1 }, unique: true, sparse: true, name: "stripe_session_unique" },
  ],
  [COLLECTIONS.payments]: [
    { key: { transactionId: 1 }, unique: true, name: "transaction_unique" },
    { key: { orderId: 1 }, name: "orderId" },
    { key: { buyerId: 1, createdAt: -1 }, name: "buyer_createdAt" },
    { key: { status: 1, createdAt: -1 }, name: "status_createdAt" },
  ],
  [COLLECTIONS.reviews]: [
    { key: { productId: 1, buyerId: 1 }, unique: true, name: "one_review_per_buyer_product" },
    { key: { productId: 1, createdAt: -1 }, name: "product_recent" },
    { key: { buyerId: 1, createdAt: -1 }, name: "buyer_recent" },
    { key: { orderId: 1 }, name: "orderId" },
  ],
  [COLLECTIONS.sessions]: [
    { key: { userId: 1 }, name: "user_sessions" },
    { key: { expiresAt: 1 }, expireAfterSeconds: 0, name: "session_ttl" },
  ],
}

export async function ensureIndexes(database) {
  for (const [collectionName, specs] of Object.entries(INDEX_SPECS)) {
    const collection = database.collection(collectionName)
    for (const spec of specs) {
      try {
        await collection.createIndexes([spec])
      } catch (error) {
        // A legacy index with the same name but a different definition (for
        // example an older partial index) is replaced with the current spec.
        if (error?.code === 85 || error?.code === 86) {
          try {
            await collection.dropIndex(spec.name)
            await collection.createIndexes([spec])
            continue
          } catch (retryError) {
            console.warn(`[db] could not rebuild index ${collectionName}.${spec.name}:`, retryError?.message)
            continue
          }
        }
        console.warn(`[db] could not create index ${collectionName}.${spec.name}:`, error?.message)
      }
    }
  }
}
