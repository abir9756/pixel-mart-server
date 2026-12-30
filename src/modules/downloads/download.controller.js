// HTTP handlers for secure downloads.
import { asyncHandler } from "../../utils/AppError.js"
import * as service from "./download.service.js"

export const authorize = asyncHandler(async (req, res) => {
  const result = await service.authorizeDownload(req.user, req.params.productId || req.body?.productId)
  res.json({ success: true, download: result })
})

export const library = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await service.listBuyerDownloads(req.userId)) })
})
