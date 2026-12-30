import { Router } from "express"

import { writeLimiter } from "../../middleware/rateLimit.js"
import { verifyBuyer } from "../../middleware/verifyToken.js"
import * as controller from "./download.controller.js"
import { streamDownload } from "./download.service.js"

// Mounted at /api/downloads — the signed token in the query authorizes access.
export const downloadFileRouter = Router()
downloadFileRouter.get("/file", streamDownload)

// Mounted at /api/buyer/downloads — verified buyers only.
export const buyerDownloadRouter = Router()
buyerDownloadRouter.use(...verifyBuyer)
buyerDownloadRouter.get("/", controller.library)
buyerDownloadRouter.post("/authorize", writeLimiter, controller.authorize)
buyerDownloadRouter.post("/:productId", writeLimiter, controller.authorize)
