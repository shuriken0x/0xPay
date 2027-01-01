import { spawn } from "node:child_process"
import path from "node:path"

const root = import.meta.dirname

// Own code and internal libraries (tsconfig aliases) are bundled.
// Everything from node_modules and Node built-ins stays external:
// loaded with native import at runtime and provided via pnpm deploy in apps/api/Dockerfile.
const INTERNAL = /^@(share|mq|chains)(\/|$)/
const isBundled = (request) => request.startsWith(".") || path.isAbsolute(request) || INTERNAL.test(request)

// In --watch mode restarts the server after every successful build
class RunNodePlugin {
  apply(compiler) {
    let child
    compiler.hooks.done.tap("RunNodePlugin", (stats) => {
      if (!compiler.watchMode || stats.hasErrors()) return
      child?.kill()
      child = spawn(process.execPath, ["--enable-source-maps", path.join(root, "dist/main.js")], {
        stdio: "inherit",
        env: { ...process.env, NODE_ENV: process.env.NODE_ENV ?? "development" },
      })
    })
  }
}

/** @type {import("@rspack/core").Configuration} */
export default {
  target: "node",
  entry: { main: "./src/main.ts" },
  devtool: "source-map",
  output: {
    path: path.join(root, "dist"),
    filename: "[name].js",
    chunkFilename: "[name].js",
    module: true,
    chunkFormat: "module",
    clean: true,
  },
  resolve: {
    extensions: [".ts", ".js"],
    // @share and @mq aliases come from tsconfig: a single source of truth
    tsConfig: path.join(root, "tsconfig.json"),
  },
  externalsType: "module-import",
  externals: [({ request }, callback) => (isBundled(request) ? callback() : callback(undefined, request))],
  module: {
    rules: [
      {
        test: /\.ts$/,
        exclude: /node_modules/,
        loader: "builtin:swc-loader",
        type: "javascript/auto",
        options: {
          jsc: {
            parser: { syntax: "typescript", decorators: true },
            // Legacy decorators + decorator metadata: Nest DI does not work without them
            transform: { legacyDecorator: true, decoratorMetadata: true },
          },
          env: { targets: "node >= 24" },
        },
      },
    ],
  },
  // Keep process.env.NODE_ENV as a runtime check so the built bundle can run in test/E2E mode as well as production.
  optimization: { minimize: false, nodeEnv: false },
  plugins: [new RunNodePlugin()],
}
