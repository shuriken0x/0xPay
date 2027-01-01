import { defineConfig } from "vitest/config"

// Root config: lets you run tests of any package from the root, e.g.
//   pnpm exec vitest related --run libs/share/src/lib/utils/retry.ts apps/api/src/app.service.ts
// Every package keeps its own vitest.config.ts; `pnpm test` still runs per package via turbo.
export default defineConfig({
  test: {
    projects: ["apps/*/vitest.config.ts", "libs/*/vitest.config.ts", "tools/*/vitest.config.ts"],
  },
})
