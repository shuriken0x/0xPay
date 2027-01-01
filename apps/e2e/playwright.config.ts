import { defineConfig, devices } from "@playwright/test"

type VideoMode = "on" | "off" | "retain-on-failure" | "on-first-retry"

const ALLOWED_VIDEO_MODES = new Set<VideoMode>(["on", "off", "retain-on-failure", "on-first-retry"])
const rawVideoMode = process.env.E2E_VIDEO as VideoMode | undefined
const videoMode: VideoMode = rawVideoMode && ALLOWED_VIDEO_MODES.has(rawVideoMode) ? rawVideoMode : "retain-on-failure"

export default defineConfig({
  testDir: "./src/specs",
  fullyParallel: true,
  workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : 2,
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["html", { open: "never" }]],
  globalSetup: "./src/project/global-setup.ts",
  globalTeardown: "./src/project/global-teardown.ts",
  use: {
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: videoMode,
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    {
      name: "mobile-chromium",
      use: { ...devices["Pixel 7"] },
      testIgnore: ["**/admin-*.spec.ts"],
      grepInvert: /@desktop-only/,
    },
    {
      name: "mobile-safari",
      use: { ...devices["iPhone 15"] },
      testIgnore: ["**/admin-*.spec.ts"],
      grepInvert: /@desktop-only/,
    },
  ],
})
