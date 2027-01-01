import { describe, expect, it } from "vitest"
import { buildImageCleanupCommand } from "./image-cleanup"

describe("buildImageCleanupCommand", () => {
  it("throws when keepCount is less than 1 or not an integer", () => {
    expect(() => buildImageCleanupCommand(["repo/api"], 0)).toThrow(RangeError)
    expect(() => buildImageCleanupCommand(["repo/api"], -2)).toThrow(RangeError)
    expect(() => buildImageCleanupCommand(["repo/api"], 1.5)).toThrow(RangeError)
  })

  it("single-quotes repository names and iterates over all repos with default keepCount 5", () => {
    const cmd = buildImageCleanupCommand(["registry.example.com/app/api", "registry.example.com/app/web"])

    expect(cmd).toContain("for repo in 'registry.example.com/app/api' 'registry.example.com/app/web'; do")
    expect(cmd).toContain('if [ "$count" -le 5 ]; then')
    expect(cmd).toContain("docker ps -a --format '{{.Image}}'")
    expect(cmd).toContain("docker image inspect --format '{{.Id}}'")
    expect(cmd).toContain("grep -v ':<none>$'")
    expect(cmd).toContain("sort -r")
    expect(cmd).toContain("docker image prune -f")
    expect(cmd).toContain('echo "image-cleanup: removed=$removed kept_limit=5"')
  })

  it("escapes single quotes in repository names safely", () => {
    const cmd = buildImageCleanupCommand(["repo'with'quote/api"], 3)

    expect(cmd).toContain("for repo in 'repo'\\''with'\\''quote/api'; do")
    expect(cmd).toContain('if [ "$count" -le 3 ]; then')
    expect(cmd).toContain('echo "image-cleanup: removed=$removed kept_limit=3"')
  })

  it("still prunes dangling images and prints summary when repos list is empty", () => {
    const cmd = buildImageCleanupCommand([], 2)

    expect(cmd).not.toContain("for repo in")
    expect(cmd).toContain("docker image prune -f")
    expect(cmd).toContain('echo "image-cleanup: removed=$removed kept_limit=2"')
  })
})
