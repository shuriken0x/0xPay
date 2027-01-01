import { ProtectedRouteGuard } from "@/components/protected-route-guard"
import { resolveInitialUser } from "@/lib/server-auth"
import { Role } from "@share/entities"
import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { NuqsAdapter } from "nuqs/adapters/next/app"
import { type ReactNode, Suspense } from "react"
import { AdminHeader } from "./ui/shell/admin-header"
import { AdminSidebar } from "./ui/shell/admin-sidebar"
import { SidebarProvider } from "./ui/shell/sidebar-provider"

export const metadata: Metadata = {
  title: {
    default: "Admin Console",
    template: "%s | 0xPay Admin",
  },
}

/**
 * Async Server Component layout that verifies authentication and Role.Admin
 * directly on the Next.js server before rendering any admin route.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const user = await resolveInitialUser()

  if (!user) {
    redirect("/sign-in?redirectTo=%2Fadmin")
  }

  if (user.role !== Role.Admin) {
    redirect("/")
  }

  return (
    <NuqsAdapter>
      <SidebarProvider>
        <Suspense fallback={null}>
          <ProtectedRouteGuard loginPath="/sign-in" />
        </Suspense>
        <div className="flex min-h-dvh">
          <AdminSidebar />
          <div className="flex min-w-0 flex-1 flex-col">
            <AdminHeader email={user.email} />
            <main className="flex-1 px-4 pb-10 pt-6 sm:px-6 lg:px-8">
              <div className="mx-auto max-w-6xl">{children}</div>
            </main>
          </div>
        </div>
      </SidebarProvider>
    </NuqsAdapter>
  )
}
