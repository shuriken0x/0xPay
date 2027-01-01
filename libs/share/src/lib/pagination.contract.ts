/** Metadata returned by page-based collection endpoints. */
export type OffsetPaginationMeta = {
  type: "offset"
  itemCount: number
  totalItems: number
  itemsPerPage: number
  totalPages: number
  currentPage: number
}

/** Metadata returned by cursor-based collection endpoints. */
export type CursorPaginationMeta = {
  type: "cursor"
  itemCount: number
  limit: number
  nextCursor: string | null
  previousCursor: string | null
  hasNext: boolean
  hasPrevious: boolean
}

export type PaginationMeta = OffsetPaginationMeta | CursorPaginationMeta

export type PaginatedResponse<T, TMeta extends PaginationMeta = OffsetPaginationMeta> = {
  items: T[]
  meta: TMeta
}

export function createOffsetPaginationMeta(params: {
  itemCount: number
  totalItems: number
  page: number
  limit: number
}): OffsetPaginationMeta {
  return {
    type: "offset",
    itemCount: params.itemCount,
    totalItems: params.totalItems,
    itemsPerPage: params.limit,
    totalPages: Math.max(1, Math.ceil(params.totalItems / params.limit)),
    currentPage: params.page,
  }
}

export function createCursorPaginationMeta(params: {
  itemCount: number
  limit: number
  nextCursor: string | null
  previousCursor: string | null
  hasNext: boolean
  hasPrevious: boolean
}): CursorPaginationMeta {
  return {
    type: "cursor",
    itemCount: params.itemCount,
    limit: params.limit,
    nextCursor: params.nextCursor,
    previousCursor: params.previousCursor,
    hasNext: params.hasNext,
    hasPrevious: params.hasPrevious,
  }
}
