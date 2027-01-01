import { z } from "zod"

export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(40, "Password must be at most 40 characters")
  .regex(/^[\x20-\x7E]+$/, "Password can only contain Latin letters, numbers, and standard special characters")
  .refine((v) => v === v.trim(), {
    message: "Password cannot start or end with a space",
  })
