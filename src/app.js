// Express application wiring. Better Auth is mounted BEFORE the JSON body
// parser so it can consume its own requests untouched.
import compression from "compression"
import cors from "cors"
import express from "express"
import helmet from "helmet"
import { toNodeHandler } from "better-auth/node"

import { getAuth } from "./config/auth.js"
import { COLLECTIONS, col } from "./config/db.js"
import { env, isGeminiConfigured, isGoogleConfigured, isStripeConfigured } from "./config/env.js"
import { apiLimiter } from "./middleware/rateLimit.js"
import { errorHandler, notFound } from "./middleware/error.js"

import { adminRouter } from "./modules/admin/admin.routes.js"
import { aiRouter } from "./modules/ai/ai.routes.js"
import {
  adminAnalyticsRouter,
  buyerAnalyticsRouter,
  sellerAnalyticsRouter,
} from "./modules/analytics/analytics.routes.js"
import { adminCategoryRouter, publicCategoryRouter } from "./modules/categories/category.routes.js"
import { buyerDownloadRouter, downloadFileRouter } from "./modules/downloads/download.routes.js"
import { homeRouter } from "./modules/home/home.routes.js"
import { buyerOrderRouter } from "./modules/orders/order.routes.js"
import { adminPaymentRouter, paymentRouter } from "./modules/payments/payment.routes.js"
import { productRouter } from "./modules/products/product.routes.js"
import { adminReviewRouter, buyerReviewRouter } from "./modules/reviews/review.routes.js"
import { publicSellerRouter, sellerRouter } from "./modules/sellers/seller.routes.js"
import { imageRouter, uploadRouter } from "./modules/uploads/upload.routes.js"
import { userRouter } from "./modules/users/user.routes.js"

export function createApp() {
  const app = express()
  app.disable("x-powered-by")

  if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY) || 1)

  app.use(
    helmet({
      // Product images and digital assets are intentionally embeddable by the
      // separate Next.js origin.
      crossOriginResourcePolicy: { policy: "cross-origin" },
      crossOriginEmbedderPolicy: false,
    })
  )

  const allowedOrigins = new Set(
    [...env.clientOrigins, env.apiUrl, "http://localhost:3000", "http://127.0.0.1:3000"].filter(Boolean)
  )
  app.use(
    cors({
      origin(origin, callback) {
        // Allow same-origin / server-to-server calls without an Origin header.
        if (!origin || allowedOrigins.has(origin)) return callback(null, true)
        return callback(null, false)
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "Cookie"],
      exposedHeaders: ["set-auth-jwt", "Content-Disposition"],
    })
  )

  // Better Auth handles /api/auth/* (sign-up, sign-in, Google OAuth, token,
  // JWKS, session, sign-out) and must see the raw request stream.
  const authHandler = toNodeHandler(getAuth())
  app.all("/api/auth/*splat", authHandler)

  app.use(express.json({ limit: "1mb" }))
  app.use(express.urlencoded({ extended: false, limit: "1mb" }))
  app.use(compression())

  // Public health/meta endpoint (never exposes secret values).
  app.get("/api/health", async (req, res) => {
    let db = "down"
    try {
      await col(COLLECTIONS.users).estimatedDocumentCount()
      db = "up"
    } catch {
      db = "down"
    }
    res.json({
      success: true,
      status: "ok",
      service: "pixelmart-server",
      db,
      environment: env.nodeEnv,
      integrations: {
        stripe: isStripeConfigured(),
        gemini: isGeminiConfigured(),
        google: isGoogleConfigured(),
      },
      timestamp: new Date().toISOString(),
    })
  })

  // Public rate limiting for the rest of the REST API.
  app.use("/api", apiLimiter)

  // ------------------------------- Public ---------------------------------
  app.use("/api/home", homeRouter)
  app.use("/api/products", productRouter)
  app.use("/api/categories", publicCategoryRouter)
  app.use("/api/sellers", publicSellerRouter)
  app.use("/api/images", imageRouter)
  app.use("/api/ai", aiRouter)
  app.use("/api/downloads", downloadFileRouter)
  app.use("/api/payments", paymentRouter)

  // ---------------------------- Authenticated ------------------------------
  app.use("/api/users", userRouter)
  app.use("/api/uploads", uploadRouter)
  app.use("/api/seller", sellerRouter)
  app.use("/api/buyer/overview", buyerAnalyticsRouter)
  app.use("/api/buyer/orders", buyerOrderRouter)
  app.use("/api/buyer/downloads", buyerDownloadRouter)
  app.use("/api/buyer/reviews", buyerReviewRouter)
  app.use("/api/seller/overview", sellerAnalyticsRouter)

  // -------------------------------- Admin ----------------------------------
  app.use("/api/admin/overview", adminAnalyticsRouter)
  app.use("/api/admin/categories", adminCategoryRouter)
  app.use("/api/admin/payments", adminPaymentRouter)
  app.use("/api/admin/reviews", adminReviewRouter)
  app.use("/api/admin", adminRouter)

  app.use(notFound)
  app.use(errorHandler)

  return app
}
