import { z } from "zod"

export const uuidSchema = z.object({
  id: z.uuidv7(),
})

/** @Query({ schema: uuidSchema }) query: UUIDDto */
export type UUIDDto = z.output<typeof uuidSchema>
