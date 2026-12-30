// Multer configuration: files are buffered in memory, validated, then streamed
// into MongoDB GridFS buckets. Nothing is written to a public web directory.
import multer from "multer"

import { env } from "../config/env.js"
import { AppError } from "../utils/AppError.js"

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"])
const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "gif", "avif"])

// Digital products are downloadable creative assets. Executables are rejected.
export const DIGITAL_EXTENSIONS = new Set([
  "zip", "rar", "7z", "tar", "gz", "pdf", "epub", "mobi",
  "fig", "sketch", "psd", "ai", "eps", "xd", "indd", "key", "pptx", "potx",
  "doc", "docx", "xls", "xlsx", "csv", "txt", "md", "rtf",
  "svg", "png", "jpg", "jpeg", "webp", "gif", "mp3", "wav", "ogg", "flac",
  "mp4", "mov", "webm", "ttf", "otf", "woff", "woff2",
  "blend", "obj", "fbx", "glb", "gltf", "stl", "c4d",
  "json", "xml", "html", "css", "js", "jsx", "ts", "tsx", "py", "php", "java", "swift", "kt",
])

function extensionOf(name) {
  const parts = String(name ?? "").toLowerCase().split(".")
  return parts.length > 1 ? parts.pop() : ""
}

const storage = multer.memoryStorage()

export const uploadImage = multer({
  storage,
  limits: { fileSize: env.maxUploadImageBytes, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = extensionOf(file.originalname)
    if (!IMAGE_TYPES.has(file.mimetype) || !IMAGE_EXTENSIONS.has(ext)) {
      return cb(
        new AppError(400, "Only JPG, PNG, WEBP, GIF or AVIF images up to 5 MB are allowed.", "INVALID_IMAGE")
      )
    }
    cb(null, true)
  },
}).single("image")

export const uploadDigital = multer({
  storage,
  limits: { fileSize: env.maxUploadDigitalBytes, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = extensionOf(file.originalname)
    if (!DIGITAL_EXTENSIONS.has(ext)) {
      return cb(
        new AppError(
          400,
          `Unsupported product file type ".${ext || "unknown"}". Upload a ZIP/RAR archive or a supported creative/document format (max 50 MB).`,
          "INVALID_FILE_TYPE"
        )
      )
    }
    cb(null, true)
  },
}).single("file")

export { extensionOf }
