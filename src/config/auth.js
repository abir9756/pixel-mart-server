// Better Auth configuration: email/password + optional Google, MongoDB adapter,
// role-aware user fields, and signed JWT issuance through the jwt plugin.
import { betterAuth } from "better-auth"
import { mongodbAdapter } from "@better-auth/mongo-adapter"
import { jwt } from "better-auth/plugins"
import { APIError, createAuthMiddleware } from "better-auth/api"

import { env, isGoogleConfigured } from "./env.js"
import { COLLECTIONS, col, getClient, getDb } from "./db.js"
import { toObjectId } from "../utils/helpers.js"

const socialProviders = {}
if (isGoogleConfigured()) {
  socialProviders.google = {
    clientId: env.googleClientId,
    clientSecret: env.googleClientSecret,
  }
}

// Better Auth is created lazily after MongoDB is connected. Importing this
// module never touches the database, so route modules can import it safely.
export function createAuth() {
  return betterAuth({
  appName: "PixelMart",
  baseURL: env.apiUrl,
  secret: env.authSecret,
  trustedOrigins: env.clientOrigins,
  database: mongodbAdapter(getDb(), { client: getClient() }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 6,
    maxPasswordLength: 128,
    autoSignIn: true,
  },
  socialProviders,
  user: {
    modelName: COLLECTIONS.users,
    additionalFields: {
      // `input: false` means clients can NEVER set these through auth payloads.
      role: {
        type: "string",
        required: false,
        defaultValue: "buyer",
        input: false,
      },
      phone: { type: "string", required: false, defaultValue: "", input: false },
      bio: { type: "string", required: false, defaultValue: "", input: false },
      isBlocked: { type: "boolean", required: false, defaultValue: false, input: false },
      sellerApplication: { type: "json", required: false, input: false },
      storeName: { type: "string", required: false, defaultValue: "", input: false },
      storeDescription: { type: "string", required: false, defaultValue: "", input: false },
      profileImage: { type: "string", required: false, defaultValue: "", input: true },
      wishlist: { type: "string[]", required: false, defaultValue: [], input: false, returned: false },
      notifications: { type: "string[]", required: false, defaultValue: [], input: false, returned: false },
    },
  },
  session: {
    modelName: COLLECTIONS.sessions,
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60 * 24,
  },
  account: { modelName: COLLECTIONS.accounts },
  verification: { modelName: COLLECTIONS.verifications },
  advanced: {
    useSecureCookies: env.isProd,
    defaultCookieAttributes: {
      httpOnly: true,
      sameSite: env.isProd ? "none" : "lax",
      secure: env.isProd,
      path: "/",
    },
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 120,
    customRules: {
      "/sign-in/email": { window: 60, max: 12 },
      "/sign-up/email": { window: 60, max: 8 },
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      // Password policy is enforced server-side as well as in the UI.
      if (ctx.path === "/sign-up/email") {
        const password = String(ctx.body?.password ?? "")
        const valid =
          password.length >= 6 &&
          /[A-Z]/.test(password) &&
          /[a-z]/.test(password)
        if (!valid) {
          throw new APIError("BAD_REQUEST", {
            message:
              "Password must be at least 6 characters and include an uppercase and a lowercase letter.",
          })
        }
      }
    }),
  },
  databaseHooks: {
    user: {
      create: {
        // Every new account (email/password or Google) starts as a buyer.
        before: async (user) => ({
          data: {
            ...user,
            role: "buyer",
            isBlocked: false,
            phone: "",
            bio: "",
            storeName: "",
            storeDescription: "",
            profileImage: user.profileImage || user.image || "",
            wishlist: [],
            notifications: [],
            // Do NOT set `sellerApplication: null` here. The MongoDB adapter
            // JSON-stringifies json-typed fields when the value is an object
            // (typeof null === "object"), which stores the string "null" and
            // later looks like a real pending application. Leaving the field
            // unset means the account simply has no application.
          },
        }),
      },
    },
    session: {
      create: {
        // Blocked accounts cannot open new sessions.
        before: async (session) => {
          const userId = toObjectId(session.userId) ?? session.userId
          const user = await col(COLLECTIONS.users).findOne(
            { _id: userId },
            { projection: { isBlocked: 1 } }
          )
          // During sign-up the hook can run just before the new user document
          // is visible, so only an existing blocked user is rejected here.
          if (user?.isBlocked) {
            throw new APIError("FORBIDDEN", {
              message: "Your account has been blocked. Please contact support.",
            })
          }
          return { data: session }
        },
      },
    },
  },
  plugins: [
    jwt({
      jwt: {
        issuer: env.jwtIssuer,
        audience: env.jwtAudience,
        expirationTime: "15m",
      },
    }),
  ],
})
}

let authInstance = null

export function getAuth() {
  if (!authInstance) authInstance = createAuth()
  return authInstance
}
