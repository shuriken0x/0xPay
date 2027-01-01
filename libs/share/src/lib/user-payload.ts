import { Role } from "./entities/role.enum"

/** Access token payload (request.payload on the backend) */
export type UserPayload = {
  id: string
  role: Role
}
