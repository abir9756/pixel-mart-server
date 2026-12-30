// File upload handlers: public images (GridFS "images") and private digital
// product files (GridFS "digitalFiles"). Digital files never get a public URL.
import { BUCKETS } from "../../config/db.js"
import { AppError, asyncHandler } from "../../utils/AppError.js"
import { formatBytes, toObjectId } from "../../utils/helpers.js"
import { getFileInfo, openReadStream, uploadBuffer } from "../../services/gridfs.js"

export const uploadImageHandler = asyncHandler(async (req, res) => {
  if (!req.file) throw new AppError(400, "Choose an image file to upload.", "NO_FILE")
  const id = await uploadBuffer(BUCKETS.images, req.file.buffer, {
    filename: req.file.originalname,
    contentType: req.file.mimetype,
    metadata: { uploadedBy: req.userId, originalName: req.file.originalname, size: req.file.size },
  })
  res.status(201).json({
    success: true,
    image: { id: String(id), url: `/api/images/${id}`, size: req.file.size },
  })
})

export const uploadDigitalHandler = asyncHandler(async (req, res) => {
  if (!req.file) throw new AppError(400, "Choose the digital product file to upload.", "NO_FILE")
  const id = await uploadBuffer(BUCKETS.digitalFiles, req.file.buffer, {
    filename: req.file.originalname,
    contentType: req.file.mimetype || "application/octet-stream",
    metadata: {
      uploadedBy: req.userId,
      originalName: req.file.originalname,
      size: req.file.size,
    },
  })
  res.status(201).json({
    success: true,
    file: {
      fileKey: String(id),
      fileName: req.file.originalname,
      size: req.file.size,
      sizeLabel: formatBytes(req.file.size),
    },
  })
})

// Public, cache-friendly image delivery. Only the `images` bucket is exposed.
export async function serveImage(req, res, next) {
  try {
    const objectId = toObjectId(req.params.id)
    const info = await getFileInfo(BUCKETS.images, objectId)
    if (!info) return res.status(404).json({ success: false, message: "Image not found.", code: "NOT_FOUND" })

    res.setHeader("Content-Type", info.metadata?.contentType || "application/octet-stream")
    res.setHeader("Content-Length", String(info.length))
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable")
    res.setHeader("X-Content-Type-Options", "nosniff")

    const stream = openReadStream(BUCKETS.images, objectId)
    stream.on("error", (error) => next(error))
    stream.pipe(res)
  } catch (error) {
    next(error)
  }
}
