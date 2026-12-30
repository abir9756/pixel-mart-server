// Server entry point: validate env, connect MongoDB, then build the app.
import { assertEnv, env } from "./config/env.js"
import { closeDB, connectDB } from "./config/db.js"

async function main() {
  assertEnv()
  await connectDB()
  const { createApp } = await import("./app.js")
  const app = createApp()

  const server = app.listen(env.port, () => {
    console.log(`PixelMart API listening on http://localhost:${env.port} (${env.nodeEnv})`)
  })

  const shutdown = async (signal) => {
    console.log(`\n${signal} received, shutting down...`)
    server.close(async () => {
      await closeDB()
      process.exit(0)
    })
    setTimeout(() => process.exit(1), 8000).unref()
  }
  process.on("SIGINT", () => shutdown("SIGINT"))
  process.on("SIGTERM", () => shutdown("SIGTERM"))
}

main().catch((error) => {
  console.error("Failed to start PixelMart API:", error)
  process.exit(1)
})
