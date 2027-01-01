import { ArgumentsHost } from "@nestjs/common"
import { describe, expect, it, vi } from "vitest"
import { APIExceptionFilter } from "./api.exception-filter"

function createMockHost(responseOverrides: Record<string, unknown> = {}) {
  const json = vi.fn()
  const type = vi.fn().mockReturnValue({ json })
  const status = vi.fn().mockReturnValue({ type })
  const response = {
    headersSent: false,
    writableEnded: false,
    status,
    type,
    json,
    ...responseOverrides,
  }
  const request = {
    method: "GET",
    originalUrl: "/api/support-chat/retrieve",
    traceId: "trace-123",
    header: vi.fn().mockReturnValue("en"),
    cookies: {},
  }
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => request,
    }),
  } as unknown as ArgumentsHost

  return { host, response, status, type, json }
}

describe("APIExceptionFilter", () => {
  it("does not attempt to write a response when headersSent is true, and still logs 500 errors", async () => {
    const filter = new APIExceptionFilter()
    const errorSpy = vi.spyOn((filter as any).logger, "error").mockImplementation(() => undefined)
    const { host, status, type, json } = createMockHost({ headersSent: true })

    await expect(filter.catch(new Error("boom"), host)).resolves.toBeUndefined()

    expect(status).not.toHaveBeenCalled()
    expect(type).not.toHaveBeenCalled()
    expect(json).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalledTimes(1)
  })

  it("writes a problem+json response when headers have not been sent", async () => {
    const filter = new APIExceptionFilter()
    vi.spyOn((filter as any).logger, "error").mockImplementation(() => undefined)
    const { host, status, type, json } = createMockHost()

    await filter.catch(new Error("boom"), host)

    expect(status).toHaveBeenCalledWith(500)
    expect(type).toHaveBeenCalledWith("application/problem+json")
    expect(json).toHaveBeenCalledTimes(1)
  })
})
