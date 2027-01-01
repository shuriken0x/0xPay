import type { CallHandler, ExecutionContext } from "@nestjs/common"
import { lastValueFrom, of } from "rxjs"
import { describe, expect, it, vi } from "vitest"
import { NullJsonInterceptor } from "./null-json.interceptor"

async function run(value: unknown) {
  const type = vi.fn()
  const context = { switchToHttp: () => ({ getResponse: () => ({ type }) }) } as unknown as ExecutionContext
  const next: CallHandler = { handle: () => of(value) }
  const result = await lastValueFrom(new NullJsonInterceptor().intercept(context, next))

  return { result, type }
}

describe("NullJsonInterceptor", () => {
  it("sends null as the JSON literal with the JSON content type", async () => {
    const { result, type } = await run(null)

    expect(result).toBe("null")
    expect(type).toHaveBeenCalledWith("application/json")
  })

  it.each([[undefined], [0], [""], [false], [{ id: 1 }]])("passes %j through untouched", async (value) => {
    const { result, type } = await run(value)

    expect(result).toBe(value)
    expect(type).not.toHaveBeenCalled()
  })
})
