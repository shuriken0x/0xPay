import { ErrorCode } from "@share"
import { describe, expect, it } from "vitest"
import { APIException } from "../api"
import { KeysetPaginationService, timestampIdCursorSchema } from "./keyset-pagination.service"

describe("KeysetPaginationService", () => {
  const scope = KeysetPaginationService.createScope("support-chat:list", { order: "DESC" })
  const otherScope = KeysetPaginationService.createScope("support-chat:list", { order: "ASC" })
  const validValues = {
    ts: "2026-12-11T09:00:00.123456Z",
    id: "01900000-0000-7000-8000-000000000001",
  }

  it("round-trips a valid cursor preserving microsecond timestamps and direction", () => {
    const encoded = KeysetPaginationService.encodeCursor({ scope, dir: "next", values: validValues })
    const decoded = KeysetPaginationService.decodeCursor(encoded, { scope, schema: timestampIdCursorSchema })

    expect(decoded).toEqual({ dir: "next", values: validValues })
  })

  it("rejects malformed cursors, empty payloads, invalid timestamps, and scope mismatches with VALIDATION_ERROR", () => {
    const wrongScopeCursor = KeysetPaginationService.encodeCursor({
      scope: otherScope,
      dir: "next",
      values: validValues,
    })
    const emptyJsonCursor = Buffer.from("{}", "utf8").toString("base64url")
    const badTsCursor = KeysetPaginationService.encodeCursor({
      scope,
      dir: "next",
      values: { ts: "2026-12-11T09:00:00.123Z", id: validValues.id },
    })

    for (const bad of ["not-json!!!", emptyJsonCursor, wrongScopeCursor, badTsCursor]) {
      expect(() => KeysetPaginationService.decodeCursor(bad, { scope, schema: timestampIdCursorSchema })).toThrowError(
        APIException,
      )
      try {
        KeysetPaginationService.decodeCursor(bad, { scope, schema: timestampIdCursorSchema })
      } catch (err) {
        const apiError = err as APIException
        expect(apiError.getStatus()).toBe(422)
        expect(apiError.toProblemDetails({}).errorCode).toBe(ErrorCode.VALIDATION_ERROR)
      }
    }
  })

  it("builds bidirectional cursor pages accurately", () => {
    const makeRow = (n: number) => ({
      id: `01900000-0000-7000-8000-00000000000${n}`,
      ts: `2026-12-11T09:00:00.00000${n}Z`,
    })

    const page1 = KeysetPaginationService.buildPage({
      rows: [makeRow(5), makeRow(4), makeRow(3)],
      limit: 2,
      cursorDir: null,
      scope,
      getValues: (row) => row,
      mapRow: (row) => row.id,
    })
    expect(page1.items).toEqual([makeRow(5).id, makeRow(4).id])
    expect(page1.meta.hasNext).toBe(true)
    expect(page1.meta.hasPrevious).toBe(false)
    expect(page1.meta.nextCursor).toEqual(expect.any(String))
    expect(page1.meta.previousCursor).toBeNull()

    const prevBack = KeysetPaginationService.buildPage({
      rows: [makeRow(2), makeRow(3), makeRow(4)],
      limit: 2,
      cursorDir: "prev",
      scope,
      getValues: (row) => row,
      mapRow: (row) => row.id,
    })
    expect(prevBack.items).toEqual([makeRow(3).id, makeRow(2).id])
    expect(prevBack.meta.hasPrevious).toBe(true)
    expect(prevBack.meta.hasNext).toBe(true)
    expect(prevBack.meta.previousCursor).toEqual(expect.any(String))
    expect(prevBack.meta.nextCursor).toEqual(expect.any(String))
  })
})
