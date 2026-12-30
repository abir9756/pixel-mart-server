// Authentication + authorization middleware.
//
// Identity comes from ONE of two cryptographically verified sources:
//   1. Authorization: Bearer <JWT> issued by Better Auth's jwt plugin. The
//      signature is verified against the server's JWKS (EdDSA) plus issuer,
//      audience and expiry checks. Decoded-but-unverified tokens are rejected.
//   2. The Better Auth session cookie (used by Next.js server components that
//      forward the cookie). The session is validated by Better Auth itself.
//
// In both cases the user record is re-loaded from MongoDB on every request so
// role changes and blocks take effect immediately. Client supplied roles, ids
// or ownership fields are never trusted.
import { createRemoteJWKSet, jwtVerify } from "jose"
import { fromNodeHeaders } from "better-auth/node"

import { getAuth } from "../config/auth.js"
import { env } from "../config/env.js"
import { COLLECTIONS, col } from "../config/db.js"
import { AppError } from "../utils/AppError.js"
import { toObjectId } from "../utils/helpers.js"

let jwks = null
function getJwks() {
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL("/api/auth/jwks", env.apiUrl))
  }
  return jwks
}

async function loadActiveUser(userId) {
  const objectId = toObjectId(userId)
  if (!objectId) return null
  const user = await col(COLLECTIONS.users).findOne({ _id: objectId })
  if (!user) return null
  if (user.isBlocked) {
    throw new AppError(
      403,
      "Your account has been blocked. Please contact PixelMart support.",
      "ACCOUNT_BLOCKED"
    )
  }
  return user
}

async function resolveUser(req) {
  const header = req.headers.authorization || ""
  if (header.startsWith("Bearer ")) {
    const token = header.slice(7).trim()
    if (!token) throw new AppError(401, "Authentication token is missing.", "UNAUTHORIZED")
    try {
      const { payload } = await jwtVerify(token, getJwks(), {
        issuer: env.jwtIssuer,
        audience: env.jwtAudience,
      })
      if (!payload?.sub) throw new Error("Token has no subject")
      return { user: await loadActiveUser(payload.sub), method: "jwt" }
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError(401, "Your session token is invalid or has expired.", "TOKEN_INVALID")
    }
  }

  // Cookie-based session fallback (verified by Better Auth, not decoded here).
  const cookie = req.headers.cookie
  if (cookie) {
    try {
      const session = await getAuth().api.getSession({
        headers: fromNodeHeaders(req.headers),
      })
      if (session?.user?.id) {
        return { user: await loadActiveUser(session.user.id), method: "session" }
      }
    } catch (error) {
      if (error instanceof AppError) throw error
      // Invalid cookie: treat as anonymous.
    }
  }
  return { user: null, method: null }
}

// Require a verified, non-blocked user.
export async function verifyToken(req, res, next) {
  const { user, method } = await resolveUser(req)
  if (!user) {
    throw new AppError(401, "You must be signed in to continue.", "UNAUTHORIZED")
  }
  req.user = user
  req.userId = String(user._id)
  req.authMethod = method
  next()
}

// Attach the user when a valid token/cookie is present, otherwise continue as
// a guest. Used by public endpoints that personalise their response.
export async function optionalAuth(req, res, next) {
  try {
    const { user, method } = await resolveUser(req)
    req.user = user ?? null
    req.userId = user ? String(user._id) : null
    req.authMethod = method
  } catch (error) {
    if (error instanceof AppError && error.code === "ACCOUNT_BLOCKED") throw error
    req.user = null
    req.userId = null
    req.authMethod = null
  }
  next()
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) throw new AppError(401, "You must be signed in to continue.", "UNAUTHORIZED")
    if (!roles.includes(req.user.role)) {
      throw new AppError(
        403,
        `This resource is only available to ${roles.join(" / ")} accounts.`,
        "FORBIDDEN_ROLE"
      )
    }
    next()
  }
}

export const verifyAdmin = [verifyToken, requireRole("admin")]
export const verifySeller = [verifyToken, requireRole("seller")]
export const verifyBuyer = [verifyToken, requireRole("buyer")]
export const verifyAnyRole = [verifyToken, requireRole("admin", "seller", "buyer")]
