// Centralised environment configuration. Every secret stays on the server.
import "dotenv/config"

function csv(value, fallback = []) {
  const list = String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
  return list.length ? list : fallback
}

const port = Number(process.env.PORT) || 4000
const nodeEnv = process.env.NODE_ENV || "development"
const isProd = nodeEnv === "production"
const clientOrigins = csv(process.env.CLIENT_ORIGIN, ["http://localhost:3000"])

export const env = {
  nodeEnv,
  isProd,
  port,
  clientOrigins,
  clientUrl: clientOrigins[0],
  apiUrl: (process.env.BETTER_AUTH_URL || `http://localhost:${port}`).replace(/\/$/, ""),
  mongoUri: process.env.MONGODB_URI || process.env.MONGODB_URL || "",
  dbName: process.env.DB_NAME || "pixelmart",
  authSecret: process.env.BETTER_AUTH_SECRET || "",
  googleClientId: process.env.GOOGLE_CLIENT_ID || "",
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
  stripeSecretKey: process.env.STRIPE_SECRET_KEY || "",
  stripeCurrency: (process.env.STRIPE_CURRENCY || "usd").toLowerCase(),
  geminiApiKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_GEMINI_API_KEY || "",
  geminiModel: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
  downloadTokenSecret:
    process.env.DOWNLOAD_TOKEN_SECRET ||
    (process.env.BETTER_AUTH_SECRET ? `${process.env.BETTER_AUTH_SECRET}:downloads` : ""),
  platformCommissionRate: 0.1,
  sellerShareRate: 0.9,
  maxUploadImageBytes: 5 * 1024 * 1024,
  maxUploadDigitalBytes: 50 * 1024 * 1024,
  jwtIssuer: (process.env.BETTER_AUTH_URL || `http://localhost:${port}`).replace(/\/$/, ""),
  jwtAudience: (process.env.BETTER_AUTH_URL || `http://localhost:${port}`).replace(/\/$/, ""),
}

export function assertEnv() {
  const problems = []
  if (!env.mongoUri) problems.push("MONGODB_URI (or MONGODB_URL) is required")
  if (!env.authSecret || env.authSecret.length < 16)
    problems.push("BETTER_AUTH_SECRET must be at least 16 characters")
  if (!env.downloadTokenSecret) problems.push("DOWNLOAD_TOKEN_SECRET is required")
  if (problems.length) {
    throw new Error(`Invalid environment configuration:\n- ${problems.join("\n- ")}`)
  }
}

export const isStripeConfigured = () =>
  Boolean(env.stripeSecretKey) &&
  env.stripeSecretKey.startsWith("sk_") &&
  !env.stripeSecretKey.includes("replace")

export const isGeminiConfigured = () =>
  Boolean(env.geminiApiKey) && !env.geminiApiKey.includes("replace")

export const isGoogleConfigured = () =>
  Boolean(env.googleClientId && env.googleClientSecret)
