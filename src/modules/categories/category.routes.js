import { Router } from "express"

import { verifyAdmin } from "../../middleware/verifyToken.js"
import { validate } from "../../middleware/validate.js"
import * as controller from "./category.controller.js"

// Public
export const publicCategoryRouter = Router()
publicCategoryRouter.get("/", controller.listPublic)

// Admin (/api/admin/categories)
export const adminCategoryRouter = Router()
adminCategoryRouter.use(...verifyAdmin)
adminCategoryRouter.get("/", controller.listAdmin)
adminCategoryRouter.post("/", validate(controller.categoryBodySchema), controller.create)
adminCategoryRouter.patch("/:id", validate(controller.categoryUpdateSchema), controller.update)
adminCategoryRouter.delete("/:id", controller.remove)
