import { Router } from "express"

import { optionalAuth } from "../../middleware/verifyToken.js"
import * as controller from "./product.controller.js"

export const productRouter = Router()

productRouter.get("/", controller.list)
productRouter.get("/featured", controller.featured)
productRouter.get("/trending", controller.trending)
productRouter.get("/recent", controller.recent)
productRouter.get("/facets", controller.facets)
productRouter.get("/:id/reviews", controller.reviews)
productRouter.get("/:id", optionalAuth, controller.detail)
