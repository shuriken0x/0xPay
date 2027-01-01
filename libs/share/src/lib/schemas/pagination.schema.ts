import { z } from "zod"
import { OrderValue } from "../order-value.enum"

export const PAGINATION_DEFAULT_LIMIT = 25
export const PAGINATION_MAX_LIMIT = 100
export const PAGINATION_MAX_PAGE = 10_000

export const sortOrderSchema = z.enum(OrderValue)
export type SortOrder = z.infer<typeof sortOrderSchema>

/**
 * Validates a sort object where at most one allowlisted sort field may be set at a time.
 * Prevents ambiguous multi-field sort payloads from silently dropping secondary fields.
 */
export function singleSortSchema<TShape extends Record<string, z.ZodOptional<typeof sortOrderSchema>>>(shape: TShape) {
  return z.object(shape).refine((value) => Object.values(value).filter((entry) => entry !== undefined).length <= 1, {
    message: "Only one sort field may be specified at a time",
  })
}

export function createOffsetPaginationSchema<
  TFilter extends z.ZodType = z.ZodObject<Record<string, never>>,
  TSort extends z.ZodType = z.ZodObject<Record<string, never>>,
>(options?: { filter?: TFilter; sort?: TSort; defaultLimit?: number; maxLimit?: number; maxPage?: number }) {
  const defaultLimit = options?.defaultLimit ?? PAGINATION_DEFAULT_LIMIT
  const maxLimit = options?.maxLimit ?? PAGINATION_MAX_LIMIT
  const maxPage = options?.maxPage ?? PAGINATION_MAX_PAGE
  const filterSchema = (options?.filter ?? z.object({})) as TFilter
  const sortSchema = (options?.sort ?? z.object({})) as TSort

  return z.object({
    page: z.coerce.number().int().min(1).max(maxPage).default(1),
    limit: z.coerce.number().int().min(1).max(maxLimit).default(defaultLimit),
    filter: filterSchema.default({} as never),
    sort: sortSchema.default({} as never),
  })
}

export function createCursorPaginationSchema(options?: { defaultLimit?: number; maxLimit?: number }) {
  const defaultLimit = options?.defaultLimit ?? PAGINATION_DEFAULT_LIMIT
  const maxLimit = options?.maxLimit ?? PAGINATION_MAX_LIMIT

  return z.object({
    cursor: z.string().trim().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(maxLimit).default(defaultLimit),
  })
}

/**
 * Base page-based pagination schema for `list` endpoints.
 * Prefer `createOffsetPaginationSchema({ filter, sort })` for feature endpoints.
 */
export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(PAGINATION_MAX_PAGE).default(1),
  limit: z.coerce.number().int().min(1).max(PAGINATION_MAX_LIMIT).default(PAGINATION_DEFAULT_LIMIT),
  sort: singleSortSchema({
    createdAt: sortOrderSchema.optional(),
  }).default({}),
})

/** Parameters for a cursor-based collection endpoint. */
export const cursorPaginationSchema = createCursorPaginationSchema()

export type PaginationQuery = z.input<typeof paginationSchema>
export type PaginationDto = z.output<typeof paginationSchema>
export type CursorPaginationQuery = z.input<typeof cursorPaginationSchema>
export type CursorPaginationDto = z.output<typeof cursorPaginationSchema>
