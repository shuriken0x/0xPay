import { describe, expect, it } from "vitest"
import { formatContainerStateSummary } from "./diagnostics"

describe("formatContainerStateSummary", () => {
  it("formats a healthy running container without errors", () => {
    const raw = JSON.stringify({
      Status: "running",
      ExitCode: 0,
      OOMKilled: false,
      Error: "",
      Health: {
        Status: "healthy",
        Log: [{ ExitCode: 0, Output: "ok\n" }],
      },
    })

    expect(formatContainerStateSummary("api", raw)).toBe(
      'api: status=running exitCode=0 oomKilled=false health=healthy lastHealthExit=0 lastHealth="ok"',
    )
  })

  it("formats a crashed unhealthy container picking the last health log entry and collapsing newlines", () => {
    const longLine = "x".repeat(260)
    const raw = JSON.stringify({
      Status: "restarting",
      ExitCode: 1,
      OOMKilled: true,
      Error: "exit status 1",
      Health: {
        Status: "unhealthy",
        Log: [
          { ExitCode: 1, Output: "earlier failure" },
          { ExitCode: 7, Output: `  wget: can't connect\n  to remote host\t  ${longLine}\n` },
        ],
      },
    })

    const summary = formatContainerStateSummary("api", raw)
    expect(summary).toContain("api: status=restarting exitCode=1 oomKilled=true")
    expect(summary).toContain('error="exit status 1"')
    expect(summary).toContain("health=unhealthy lastHealthExit=7")
    expect(summary).toContain("lastHealth=\"wget: can't connect to remote host ")
    expect(summary).not.toContain("earlier failure")
    expect(summary).not.toContain("\n")
    expect(summary).toContain('..."')
  })

  it("returns unavailable for empty or malformed JSON", () => {
    expect(formatContainerStateSummary("api", "")).toBe("api: unavailable")
    expect(formatContainerStateSummary("api", "   \n  ")).toBe("api: unavailable")
    expect(formatContainerStateSummary("web", "{not-json")).toBe("web: unavailable")
    expect(formatContainerStateSummary("web", "null")).toBe("web: unavailable")
    expect(formatContainerStateSummary("web", "[]")).toBe("web: unavailable")
  })
})
