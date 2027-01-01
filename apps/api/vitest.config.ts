import swc from "unplugin-swc"
import { defineConfig, mergeConfig } from "vitest/config"
import shared from "../../vitest.shared.ts"

const integration = process.env.VITEST_INTEGRATION === "1"
const e2e = process.env.VITEST_E2E === "1"
const live = process.env.VITEST_LIVE === "1"

// Unit tests: *.spec.ts.
// Integration tests (*.int.spec.ts) use an isolated database per Vitest worker
// ("<db>_test_<worker>", created on demand, never the development one):
//   pnpm --filter @app/api run test:int
// E2E tests (*.e2e.spec.ts) boot the real AppModule on an ephemeral port:
//   pnpm --filter @app/api run test:e2e
// Live tests (*.live.spec.ts) hit real external services (RDAP, DNS, sites); they can be flaky and are
// never part of `test`: pnpm --filter @app/api run test:live
const include = e2e
  ? ["src/**/*.e2e.spec.ts", "test/**/*.e2e.spec.ts"]
  : integration
    ? ["src/**/*.int.spec.ts", "test/**/*.int.spec.ts"]
    : live
      ? ["src/**/*.live.spec.ts"]
      : ["src/**/*.spec.ts"]
const exclude = e2e || integration || live ? [] : ["**/*.int.spec.ts", "**/*.e2e.spec.ts", "**/*.live.spec.ts"]

export default mergeConfig(
  shared,
  defineConfig({
    // SWC emits decorator metadata: Nest DI does not work without it
    plugins: [
      swc.vite({
        module: { type: "es6" },
        jsc: {
          parser: { syntax: "typescript", decorators: true },
          transform: { legacyDecorator: true, decoratorMetadata: true },
          target: "es2023",
        },
      }),
    ],
    test: {
      name: "api",
      environment: "node",
      include,
      exclude,
      fileParallelism: true,
      maxWorkers: e2e ? 3 : undefined,
      globalSetup: e2e || integration || live ? ["test/global-setup.ts"] : [],
      testTimeout: live ? 60_000 : undefined,
    },
  }),
)
