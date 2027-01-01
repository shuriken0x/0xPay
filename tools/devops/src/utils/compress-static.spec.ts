import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { buildCompressStaticCommand } from "./compress-static"

describe("buildCompressStaticCommand", () => {
  let tmpDir: string
  let staticDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "compress-static-test-"))
    staticDir = path.join(tmpDir, "deployment", "static")
    fs.mkdirSync(staticDir, { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  function runScript(opts?: { force?: boolean }): string {
    return execFileSync("sh", ["-eu", "-c", buildCompressStaticCommand(opts)], {
      cwd: tmpDir,
      encoding: "utf-8",
    }).trim()
  }

  it("compresses matching files and skips non-matching files", () => {
    fs.writeFileSync(path.join(staticDir, "app.js"), "console.log('hello world');")
    fs.writeFileSync(path.join(staticDir, "styles.css"), "body { color: red; }")
    fs.writeFileSync(path.join(staticDir, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const output = runScript()

    expect(output).toContain("compressed=2 skipped=0 removed=0")
    expect(fs.existsSync(path.join(staticDir, "app.js.gz"))).toBe(true)
    expect(fs.existsSync(path.join(staticDir, "styles.css.gz"))).toBe(true)
    expect(fs.existsSync(path.join(staticDir, "image.png.gz"))).toBe(false)
    expect(zlib.gunzipSync(fs.readFileSync(path.join(staticDir, "app.js.gz"))).toString("utf-8")).toBe(
      "console.log('hello world');",
    )
  })

  it("skips unchanged files on subsequent runs", () => {
    fs.writeFileSync(path.join(staticDir, "app.js"), "console.log('v1');")

    expect(runScript()).toContain("compressed=1 skipped=0 removed=0")
    expect(runScript()).toContain("compressed=0 skipped=1 removed=0")
  })

  it("re-compresses modified source files even when mtime is moved backwards", () => {
    const jsPath = path.join(staticDir, "app.js")
    const gzPath = path.join(staticDir, "app.js.gz")
    fs.writeFileSync(jsPath, "console.log('v1');")
    const t2 = new Date("2025-06-01T00:00:00Z")
    fs.utimesSync(jsPath, t2, t2)

    expect(runScript()).toContain("compressed=1 skipped=0 removed=0")
    expect(zlib.gunzipSync(fs.readFileSync(gzPath)).toString("utf-8")).toBe("console.log('v1');")

    fs.writeFileSync(jsPath, "console.log('v2');")
    const t1 = new Date("2025-01-01T00:00:00Z")
    fs.utimesSync(jsPath, t1, t1)

    expect(runScript()).toContain("compressed=1 skipped=0 removed=0")
    expect(zlib.gunzipSync(fs.readFileSync(gzPath)).toString("utf-8")).toBe("console.log('v2');")
  })

  it("re-compresses unchanged files when force is true", () => {
    fs.writeFileSync(path.join(staticDir, "app.js"), "console.log('same');")

    expect(runScript()).toContain("compressed=1 skipped=0 removed=0")
    expect(runScript({ force: true })).toContain("compressed=1 skipped=0 removed=0")
  })

  it("removes orphaned .gz files when source file is deleted", () => {
    const jsPath = path.join(staticDir, "old.js")
    const gzPath = path.join(staticDir, "old.js.gz")
    fs.writeFileSync(jsPath, "console.log('old');")

    expect(runScript()).toContain("compressed=1 skipped=0 removed=0")
    expect(fs.existsSync(gzPath)).toBe(true)

    fs.unlinkSync(jsPath)
    expect(runScript()).toContain("compressed=0 skipped=0 removed=1")
    expect(fs.existsSync(gzPath)).toBe(false)
  })

  it("handles filenames containing spaces safely", () => {
    const spacedPath = path.join(staticDir, "my asset.js")
    const spacedGzPath = path.join(staticDir, "my asset.js.gz")
    fs.writeFileSync(spacedPath, "console.log('spaced');")

    expect(runScript()).toContain("compressed=1 skipped=0 removed=0")
    expect(fs.existsSync(spacedGzPath)).toBe(true)
    expect(zlib.gunzipSync(fs.readFileSync(spacedGzPath)).toString("utf-8")).toBe("console.log('spaced');")
    expect(runScript()).toContain("compressed=0 skipped=1 removed=0")

    fs.unlinkSync(spacedPath)
    expect(runScript()).toContain("compressed=0 skipped=0 removed=1")
    expect(fs.existsSync(spacedGzPath)).toBe(false)
  })
})
