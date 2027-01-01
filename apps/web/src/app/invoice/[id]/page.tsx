import { InvoiceCheckout } from "@/components/invoice-checkout"

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <InvoiceCheckout invoiceId={id} />
}
