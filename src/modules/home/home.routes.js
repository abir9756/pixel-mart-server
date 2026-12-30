import { Router } from "express"

import { asyncHandler } from "../../utils/AppError.js"
import { getHomePayload } from "./home.service.js"

export const homeRouter = Router()

homeRouter.get("/", asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await getHomePayload()) })
}))
