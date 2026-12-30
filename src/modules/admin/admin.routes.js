import { Router } from "express"

import { writeLimiter } from "../../middleware/rateLimit.js"
import { validate } from "../../middleware/validate.js"
import { verifyAdmin } from "../../middleware/verifyToken.js"
import * as controller from "./admin.controller.js"

// Mounted at /api/admin (every route requires an active admin account)
export const adminRouter = Router()
adminRouter.use(...verifyAdmin)

adminRouter.get("/users", controller.listUsers)
adminRouter.get("/users/:id", controller.getUser)
adminRouter.patch("/users/:id/role", writeLimiter, validate(controller.roleSchema), controller.changeRole)
adminRouter.patch("/users/:id/block", writeLimiter, validate(controller.blockSchema), controller.setBlocked)

adminRouter.get("/seller-applications", controller.listSellerApplications)
adminRouter.post("/seller-applications/:userId/approve", writeLimiter, controller.approveSeller)
adminRouter.post("/seller-applications/:userId/reject", writeLimiter, validate(controller.rejectSchema), controller.rejectSeller)

adminRouter.get("/products", controller.listProducts)
adminRouter.delete("/products/:id", writeLimiter, controller.deleteProduct)
adminRouter.post("/products/:id/:action", writeLimiter, controller.productAction)

adminRouter.get("/orders", controller.listOrders)
adminRouter.get("/orders/:id", controller.getOrder)
