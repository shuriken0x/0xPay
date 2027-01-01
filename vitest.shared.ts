import { defineConfig } from "vitest/config"

// Shared part of the Vitest config. The @share, @mq, @client aliases
// come from the package tsconfig (it extends tsconfig.base.json), resolved by Vite itself.
export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    passWithNoTests: true,
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      reportsDirectory: "./coverage",
      exclude: ["**/*.spec.*", "**/*.test.*", "**/test/**", "**/dist/**", "**/.next/**", "**/coverage/**"],
    },
  },
})
