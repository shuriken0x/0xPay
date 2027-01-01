import { describe, expect, it } from "vitest"
import { createCursorPaginationMeta, createOffsetPaginationMeta } from "../pagination.contract"
import {
  PAGINATION_MAX_LIMIT,
  PAGINATION_MAX_PAGE,
  cursorPaginationSchema,
  paginationSchema,
} from "./pagination.schema"

describe("pagination schemas and meta builders", () => {
  it("applies defaults and upper bounds on offset pagination", () => {
    expect(paginationSchema.parse({})).toMatchObject({ page: 1, limit: 25, sort: {} })
    expect(paginationSchema.safeParse({ page: 0 }).success).toBe(false)
    expect(paginationSchema.safeParse({ page: PAGINATION_MAX_PAGE + 1 }).success).toBe(false)
    expect(paginationSchema.safeParse({ limit: PAGINATION_MAX_LIMIT + 1 }).success).toBe(false)
  })

  it("applies defaults on cursor pagination schemas", () => {
    expect(cursorPaginationSchema.parse({})).toEqual({ limit: 25 })
    expect(cursorPaginationSchema.safeParse({ limit: PAGINATION_MAX_LIMIT + 1 }).success).toBe(false)
  })

  it("rejects empty or whitespace-only cursors", () => {
    expect(cursorPaginationSchema.safeParse({ cursor: "" }).success).toBe(false)
    expect(cursorPaginationSchema.safeParse({ cursor: "   " }).success).toBe(false)
    expect(cursorPaginationSchema.parse({ cursor: " abc " }).cursor).toBe("abc")
  })

  it("computes offset pagination metadata accurately", () => {
    expect(createOffsetPaginationMeta({ itemCount: 0, totalItems: 0, page: 1, limit: 25 })).toEqual({
      type: "offset",
      itemCount: 0,
      totalItems: 0,
      itemsPerPage: 25,
      totalPages: 1,
      currentPage: 1,
    })

    expect(createOffsetPaginationMeta({ itemCount: 5, totalItems: 55, page: 3, limit: 25 })).toEqual({
      type: "offset",
      itemCount: 5,
      totalItems: 55,
      itemsPerPage: 25,
      totalPages: 3,
      currentPage: 3,
    })
  })

  it("builds cursor pagination metadata", () => {
    expect(
      createCursorPaginationMeta({
        itemCount: 2,
        limit: 2,
        nextCursor: "next",
        previousCursor: null,
        hasNext: true,
        hasPrevious: false,
      }),
    ).toEqual({
      type: "cursor",
      itemCount: 2,
      limit: 2,
      nextCursor: "next",
      previousCursor: null,
      hasNext: true,
      hasPrevious: false,
    })
  })
})
