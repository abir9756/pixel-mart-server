import { Router } from "express"

import { verifyToken } from "../../middleware/verifyToken.js"
import { validate } from "../../middleware/validate.js"
import { writeLimiter } from "../../middleware/rateLimit.js"
import * as controller from "./user.controller.js"

// Mounted at /api/users (all authenticated, non-blocked accounts)
export const userRouter = Router()
userRouter.use(verifyToken)

userRouter.get("/me", controller.me)
userRouter.patch("/me", writeLimiter, validate(controller.updateProfileSchema), controller.updateMe)

userRouter.get("/notifications", controller.notifications)
userRouter.post("/notifications/read-all", writeLimiter, controller.readAllNotifications)
userRouter.post("/notifications/:id/read", writeLimiter, controller.readNotification)

userRouter.get("/wishlist", controller.wishlist)
userRouter.post("/wishlist/:productId", writeLimiter, controller.addWishlist)
userRouter.delete("/wishlist/:productId", writeLimiter, controller.removeWishlist)
