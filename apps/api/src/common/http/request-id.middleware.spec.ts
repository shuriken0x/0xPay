import { describe, expect, it, vi } from "vitest"
import { RequestIdMiddleware } from "./request-id.middleware"

describe("RequestIdMiddleware", () => {
  it("preserves a safe incoming request id", () => {
    const middleware = new RequestIdMiddleware()
    const request = { header: vi.fn().mockReturnValue("client-request-1") } as any
    const response = { setHeader: vi.fn() } as any
    const next = vi.fn()

    middleware.use(request, response, next)

    expect(request.traceId).toBe("client-request-1")
    expect(response.setHeader).toHaveBeenCalledWith("x-request-id", "client-request-1")
    expect(next).toHaveBeenCalledOnce()
  })

  it("generates a request id when the incoming value is unsafe", () => {
    const middleware = new RequestIdMiddleware()
    const request = { header: vi.fn().mockReturnValue("request\nforged") } as any
    const response = { setHeader: vi.fn() } as any
    const next = vi.fn()

    middleware.use(request, response, next)

    expect(request.traceId).toMatch(/^[0-9a-f-]{36}$/)
    expect(response.setHeader).toHaveBeenCalledWith("x-request-id", request.traceId)
    expect(next).toHaveBeenCalledOnce()
  })
})
