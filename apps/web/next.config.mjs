// @ts-check
import path from "node:path"
import process from "node:process"

const workspaceRoot = path.resolve(import.meta.dirname, "../..")
const nodeEnv = process.env.NODE_ENV || "development"

/** @type {import("next").NextConfig} */
const nextConfig = {
  output: "standalone",
  ...(nodeEnv === "development" && process.env.DEV_NEXT_DIST_DIR ? { distDir: process.env.DEV_NEXT_DIST_DIR } : {}),
  outputFileTracingRoot: workspaceRoot,
  reactStrictMode: true,
  poweredByHeader: false,
  typescript: {
    ignoreBuildErrors: false,
  },
  turbopack: { root: workspaceRoot },
  allowedDevOrigins: ["localhost", "127.0.0.1"],
}

export default nextConfig
