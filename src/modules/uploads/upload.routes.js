import { Router } from "express"

import { verifySeller, verifyToken } from "../../middleware/verifyToken.js"
import { uploadDigital, uploadImage } from "../../middleware/upload.js"
import * as controller from "./upload.controller.js"

// Mounted at /api/uploads
export const uploadRouter = Router()
uploadRouter.post("/image", verifyToken, uploadImage, controller.uploadImageHandler)
uploadRouter.post("/digital", verifySeller, uploadDigital, controller.uploadDigitalHandler)

// Mounted at /api/images
export const imageRouter = Router()
imageRouter.get("/:id", controller.serveImage)
