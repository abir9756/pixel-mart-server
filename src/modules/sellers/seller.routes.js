import { Router } from "express"

import { writeLimiter } from "../../middleware/rateLimit.js"
import { validate } from "../../middleware/validate.js"
import { verifyBuyer, verifySeller, verifyToken } from "../../middleware/verifyToken.js"
import * as controller from "./seller.controller.js"

// Mounted at /api/seller
export const sellerRouter = Router()

// Any authenticated user can read their own application status.
sellerRouter.get("/application", verifyToken, controller.applicationStatus)

// Only buyers (not sellers/admins) can apply.
sellerRouter.post(
  "/apply",
  writeLimiter,
  verifyBuyer,
  validate(controller.applicationSchema),
  controller.apply
)

// Everything below requires an approved, non-blocked seller account.
sellerRouter.use(...verifySeller)

sellerRouter.get("/overview", controller.overview)
sellerRouter.get("/profile", controller.profile)
sellerRouter.patch("/profile", writeLimiter, validate(controller.sellerProfileSchema), controller.updateProfile)

sellerRouter.get("/products", controller.listProducts)
sellerRouter.post("/products", writeLimiter, validate(controller.productCreateSchema), controller.createProduct)
sellerRouter.get("/products/:id", controller.getProduct)
sellerRouter.patch("/products/:id", writeLimiter, validate(controller.productUpdateSchema), controller.updateProduct)
sellerRouter.delete("/products/:id", writeLimiter, controller.deleteProduct)
sellerRouter.post("/products/:id/archive", writeLimiter, controller.archiveProduct)
sellerRouter.post("/products/:id/restore", writeLimiter, controller.restoreProduct)

sellerRouter.get("/sales", controller.sales)
sellerRouter.get("/earnings", controller.earnings)
sellerRouter.get("/reviews", controller.reviews)

// Mounted at /api/sellers (public creator profiles)
export const publicSellerRouter = Router()
publicSellerRouter.get("/:id", controller.publicProfile)
