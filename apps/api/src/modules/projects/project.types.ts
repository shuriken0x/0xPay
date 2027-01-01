import type { projects } from "@share/db/schema"

export type AuthenticatedProject = typeof projects.$inferSelect & {
  userBanned: boolean
}
