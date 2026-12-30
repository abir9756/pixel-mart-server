import { Router } from "express"

import { checkoutLimiter, writeLimiter } from "../../middleware/rateLimit.js"
import { validate } from "../../middleware/validate.js"
import { verifyAdmin, verifyBuyer } from "../../middleware/verifyToken.js"
import * as controller from "./payment.controller.js"

// Mounted at /api/payments
export const paymentRouter = Router()
paymentRouter.get("/config", controller.config)
paymentRouter.post("/checkout", checkoutLimiter, ...verifyBuyer, validate(controller.checkoutSchema), controller.checkout)
paymentRouter.post("/verify-session", writeLimiter, ...verifyBuyer, validate(controller.sessionSchema), controller.verifySession)
paymentRouter.post("/cancel-session", writeLimiter, ...verifyBuyer, validate(controller.sessionSchema), controller.cancelSession)

// Mounted at /api/admin/payments
export const adminPaymentRouter = Router()
adminPaymentRouter.use(...verifyAdmin)
adminPaymentRouter.get("/", controller.adminList)
