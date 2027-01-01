import { z } from "zod"

export const bigIntIdSchema = z.object({
  id: z.coerce.number().int().positive().transform(String),
})

/** @Query({ schema: bigIntIdSchema }) query: BigIntID */
export type BigIntID = z.output<typeof bigIntIdSchema>
