// Embedded in-app notifications (stored on the user document as a capped list).
import { ObjectId } from "mongodb"

import { COLLECTIONS, col } from "../config/db.js"

export async function pushNotification(userId, { type = "info", title, message = "", link = "" }) {
  const _id = new ObjectId(String(userId))
  const now = new Date()
  await col(COLLECTIONS.users).updateOne(
    { _id },
    {
      $push: {
        notifications: {
          $each: [{ _id: new ObjectId(), type, title, message, link, read: false, createdAt: now }],
          $position: 0,
          $slice: 50,
        },
      },
      $set: { updatedAt: now },
    }
  )
}
