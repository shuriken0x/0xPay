import { createCursorPaginationMeta, ErrorCode, type CursorPaginationMeta, type PaginatedResponse } from "@share"
import { createHash } from "crypto"
import { sql, type AnyColumn } from "drizzle-orm"
import { z } from "zod"
import { APIException } from "../api"

export type CursorDirection = "next" | "prev"

export type DecodedKeysetCursor<TValues> = {
  dir: CursorDirection
  values: TValues
}

const cursorEnvelopeSchema = z.object({
  v: z.literal(1),
  scope: z.string().min(1),
  dir: z.enum(["next", "prev"]),
  values: z.unknown(),
})

/** Microsecond-exact UTC ISO-8601 timestamp produced by PostgreSQL `to_char(..., 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`. */
export const cursorTimestampSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/)

export const timestampIdCursorSchema = z.object({
  ts: cursorTimestampSchema,
  id: z.uuid(),
})

export type TimestampIdCursor = z.output<typeof timestampIdCursorSchema>

function invalidCursorException() {
  return new APIException(ErrorCode.VALIDATION_ERROR, [{ message: "Invalid pagination cursor", path: ["cursor"] }])
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(",")}}`
}

export class KeysetPaginationService {
  /**
   * Builds a compact deterministic scope token binding a cursor to a specific endpoint,
   * sort order, and active filter context.
   */
  public static createScope(endpoint: string, context?: Record<string, unknown>): string {
    const fingerprint = context ? `${endpoint}:${stableStringify(context)}` : endpoint
    return createHash("sha256").update(fingerprint).digest("base64url").slice(0, 16)
  }

  /**
   * Formats a PostgreSQL timestamptz column with full microsecond precision so keyset
   * cursors never lose sub-millisecond digits through JavaScript `Date`.
   */
  public static formatTimestamp(column: AnyColumn) {
    return sql<string>`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
  }

  public static encodeCursor<TValues>(params: { scope: string; dir: CursorDirection; values: TValues }): string {
    const payload = JSON.stringify({
      v: 1,
      scope: params.scope,
      dir: params.dir,
      values: params.values,
    })
    return Buffer.from(payload, "utf8").toString("base64url")
  }

  public static decodeCursor<TSchema extends z.ZodType>(
    cursor: string,
    params: { scope: string; schema: TSchema },
  ): DecodedKeysetCursor<z.output<TSchema>> {
    let raw: unknown
    try {
      raw = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))
    } catch {
      throw invalidCursorException()
    }

    const envelope = cursorEnvelopeSchema.safeParse(raw)
    if (!envelope.success || envelope.data.scope !== params.scope) {
      throw invalidCursorException()
    }

    const values = params.schema.safeParse(envelope.data.values)
    if (!values.success) {
      throw invalidCursorException()
    }

    return {
      dir: envelope.data.dir,
      values: values.data,
    }
  }

  /**
   * Turns `limit + 1` rows fetched in either forward (`next`/initial) or reverse (`prev`)
   * direction into a normalized page with bidirectional `CursorPaginationMeta`.
   */
  public static buildPage<TRow, TItem, TValues>(params: {
    rows: TRow[]
    limit: number
    cursorDir: CursorDirection | null
    scope: string
    getValues: (row: TRow) => TValues
    mapRow: (row: TRow) => TItem
  }): PaginatedResponse<TItem, CursorPaginationMeta> {
    const { rows, limit, cursorDir, scope, getValues, mapRow } = params
    const hasExtra = rows.length > limit
    const sliced = hasExtra ? rows.slice(0, limit) : rows
    const orderedRows = cursorDir === "prev" ? sliced.toReversed() : sliced

    const hasNext = cursorDir === "prev" ? orderedRows.length > 0 : hasExtra
    const hasPrevious = cursorDir === "prev" ? hasExtra : cursorDir === "next" && orderedRows.length > 0

    const first = orderedRows[0]
    const last = orderedRows.at(-1)

    return {
      items: orderedRows.map(mapRow),
      meta: createCursorPaginationMeta({
        itemCount: orderedRows.length,
        limit,
        nextCursor: hasNext && last ? this.encodeCursor({ scope, dir: "next", values: getValues(last) }) : null,
        previousCursor:
          hasPrevious && first ? this.encodeCursor({ scope, dir: "prev", values: getValues(first) }) : null,
        hasNext,
        hasPrevious,
      }),
    }
  }
}
