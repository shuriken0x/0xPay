import type { InferSelectModel } from "drizzle-orm"
import type { sessions } from "../db/schema"
import type { Role } from "./role.enum"

export type SessionCountry = {
  code: string
  name: string
}

/** Payload stored in `session.sess`. */
export type SessionData = {
  ip: string | null
  country: SessionCountry | null
  userAgent: string | null
  userId: string
  role: Role
  lastActiveAt: string
}

export type Session = InferSelectModel<typeof sessions>
