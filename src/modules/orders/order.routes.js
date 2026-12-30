import { Router } from "express"

import { verifyBuyer } from "../../middleware/verifyToken.js"
import * as controller from "./order.controller.js"

// Mounted at /api/buyer/orders
export const buyerOrderRouter = Router()
buyerOrderRouter.use(...verifyBuyer)
buyerOrderRouter.get("/", controller.list)
buyerOrderRouter.get("/:id", controller.detail)
