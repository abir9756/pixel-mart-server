import { Router } from "express"

import { verifyAdmin, verifyBuyer, verifySeller } from "../../middleware/verifyToken.js"
import * as controller from "./analytics.controller.js"

// Mounted at /api/admin/overview, /api/seller/overview, /api/buyer/overview
export const adminAnalyticsRouter = Router()
adminAnalyticsRouter.use(...verifyAdmin)
adminAnalyticsRouter.get("/", controller.adminOverview)

export const sellerAnalyticsRouter = Router()
sellerAnalyticsRouter.use(...verifySeller)
sellerAnalyticsRouter.get("/", controller.sellerOverview)

export const buyerAnalyticsRouter = Router()
buyerAnalyticsRouter.use(...verifyBuyer)
buyerAnalyticsRouter.get("/", controller.buyerOverview)
