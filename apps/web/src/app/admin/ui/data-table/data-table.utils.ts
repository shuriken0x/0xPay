import type { OffsetPaginationMeta } from "@share"
import { range } from "lodash-es"

export type PaginationRangeItem = number | "ellipsis"

const SIBLING_COUNT = 1

export function getShowingEntriesLabel(meta: OffsetPaginationMeta | undefined): string {
  if (!meta || meta.itemCount === 0) {
    return "0 entries"
  }
  const start = (meta.currentPage - 1) * meta.itemsPerPage + 1
  const end = start + meta.itemCount - 1
  return `Showing ${start}–${end} of ${meta.totalItems}`
}

export function getPaginationRange(currentPage: number, totalPages: number): PaginationRangeItem[] {
  const totalVisible = SIBLING_COUNT * 2 + 5
  if (totalPages <= totalVisible) {
    return range(1, totalPages + 1)
  }

  const leftSibling = Math.max(currentPage - SIBLING_COUNT, 1)
  const rightSibling = Math.min(currentPage + SIBLING_COUNT, totalPages)
  const showLeftEllipsis = leftSibling > 2
  const showRightEllipsis = rightSibling < totalPages - 1

  if (!showLeftEllipsis && showRightEllipsis) {
    const leftCount = 3 + SIBLING_COUNT * 2
    return [...range(1, leftCount + 1), "ellipsis", totalPages]
  }
  if (showLeftEllipsis && !showRightEllipsis) {
    const rightCount = 3 + SIBLING_COUNT * 2
    return [1, "ellipsis", ...range(totalPages - rightCount + 1, totalPages + 1)]
  }
  return [1, "ellipsis", ...range(leftSibling, rightSibling + 1), "ellipsis", totalPages]
}
