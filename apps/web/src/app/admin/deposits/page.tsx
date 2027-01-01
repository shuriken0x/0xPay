import { redirect } from "next/navigation"

export default function AdminDepositsRedirectPage() {
  redirect("/admin/transactions")
}
