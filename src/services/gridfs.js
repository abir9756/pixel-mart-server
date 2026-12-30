// GridFS helpers for public images and private digital product files.
import { Readable } from "node:stream"

import { getBucket } from "../config/db.js"
import { toObjectId } from "../utils/helpers.js"

export async function uploadBuffer(bucketName, buffer, { filename, contentType, metadata = {} }) {
  const bucket = getBucket(bucketName)
  const upload = bucket.openUploadStream(filename, {
    metadata: { ...metadata, contentType },
  })
  await new Promise((resolve, reject) => {
    const readable = Readable.from(buffer)
    readable.on("error", reject)
    upload.on("error", reject)
    upload.on("finish", resolve)
    readable.pipe(upload)
  })
  return upload.id
}

export async function getFileInfo(bucketName, id) {
  const objectId = toObjectId(id)
  if (!objectId) return null
  const files = getBucket(bucketName).find({ _id: objectId })
  for await (const file of files) return file
  return null
}

export function openReadStream(bucketName, id) {
  const objectId = toObjectId(id)
  if (!objectId) return null
  return getBucket(bucketName).openDownloadStream(objectId)
}

export async function deleteFile(bucketName, id) {
  const objectId = toObjectId(id)
  if (!objectId) return
  try {
    await getBucket(bucketName).delete(objectId)
  } catch {
    // File already removed: deleting is idempotent.
  }
}

export function fileExtension(name) {
  const parts = String(name ?? "").split(".")
  return parts.length > 1 ? parts.pop().toLowerCase() : ""
}
