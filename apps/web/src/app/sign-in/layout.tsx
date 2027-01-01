import { resolveInitialUser } from "@/lib/server-auth"
import { Role } from "@share/entities"
import { redirect } from "next/navigation"
import type { ReactNode } from "react"

export default async function SignInLayout({ children }: { children: ReactNode }) {
  const user = await resolveInitialUser()
  if (user?.role === Role.Admin) {
    redirect("/admin")
  }
  return children
}
