import { z } from "zod"

/**
 * A boolean in a query string: "true" / "false" (qs and URLSearchParams give strings), or a real boolean.
 * Not z.coerce.boolean(): it reads "false" as true.
 */
export const queryBooleanSchema = z.union([
  z.boolean(),
  z.enum(["true", "false"]).transform((value) => value === "true"),
])
