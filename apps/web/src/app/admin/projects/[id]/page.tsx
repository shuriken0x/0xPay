"use client"

import { CopyableAddress } from "@/components/copyable-address"
import { type AdminProjectItem, type TestWebhookResult, webApi } from "@/lib/api"
import { ChargeEvent, InvoiceEvent, WebhookType } from "@share/entities"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, Check, Copy, KeyRound, Loader2, Save, Send } from "lucide-react"
import Link from "next/link"
import { useParams } from "next/navigation"
import { type FormEvent, useEffect, useState } from "react"

const ALL_INVOICE_EVENTS = Object.values(InvoiceEvent)
const ALL_CHARGE_EVENTS = Object.values(ChargeEvent)

const DEFAULT_INVOICE_EVENTS: InvoiceEvent[] = [
  InvoiceEvent.PendingPayment,
  InvoiceEvent.ConfirmedPayment,
  InvoiceEvent.FailedPayment,
  InvoiceEvent.UnderPaid,
  InvoiceEvent.Paid,
  InvoiceEvent.OverPaid,
  InvoiceEvent.Expired,
]

function toggleInList<T extends string>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value]
}

export default function AdminProjectDetailPage() {
  const params = useParams<{ id: string }>()
  const projectId = params.id
  const queryClient = useQueryClient()

  const { data, isLoading, isError } = useQuery({
    queryKey: ["admin", "project", projectId],
    queryFn: () => webApi.getProject(projectId),
  })

  const [name, setName] = useState("")
  const [tolerancePercent, setTolerancePercent] = useState("1")
  const [minPriceInUsd, setMinPriceInUsd] = useState("1")
  const [invoiceWebhookUrl, setInvoiceWebhookUrl] = useState("")
  const [chargeWebhookUrl, setChargeWebhookUrl] = useState("")
  const [invoiceEvents, setInvoiceEvents] = useState<InvoiceEvent[]>(DEFAULT_INVOICE_EVENTS)
  const [chargeEvents, setChargeEvents] = useState<ChargeEvent[]>(ALL_CHARGE_EVENTS)
  const [rotatedSecret, setRotatedSecret] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [savedBanner, setSavedBanner] = useState(false)
  const [testResults, setTestResults] = useState<Partial<Record<WebhookType, TestWebhookResult>>>({})
  const [testingType, setTestingType] = useState<WebhookType | null>(null)

  useEffect(() => {
    if (!data) return
    const timer = window.setTimeout(() => {
      setName(data.name)
      setTolerancePercent(String(data.invoice.tolerancePercent))
      setMinPriceInUsd(String(data.invoice.minPriceInUsd))
      setInvoiceWebhookUrl(data.webhook?.[WebhookType.Invoice]?.url ?? "")
      setChargeWebhookUrl(data.webhook?.[WebhookType.Charge]?.url ?? "")
      setInvoiceEvents(
        (data.webhook?.[WebhookType.Invoice]?.events as InvoiceEvent[] | undefined) ?? DEFAULT_INVOICE_EVENTS,
      )
      setChargeEvents((data.webhook?.[WebhookType.Charge]?.events as ChargeEvent[] | undefined) ?? ALL_CHARGE_EVENTS)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [data])

  const updateMutation = useMutation({
    mutationFn: (payload: Parameters<typeof webApi.updateProject>[1]) => webApi.updateProject(projectId, payload),
    onSuccess: (updated: AdminProjectItem) => {
      if (updated.secret) {
        setRotatedSecret(updated.secret)
      }
      setSavedBanner(true)
      window.setTimeout(() => setSavedBanner(false), 2500)
      void queryClient.invalidateQueries({ queryKey: ["admin", "project", projectId] })
      void queryClient.invalidateQueries({ queryKey: ["data-table", "admin-projects"] })
    },
  })

  const testWebhookMutation = useMutation({
    mutationFn: (type: WebhookType) => {
      setTestingType(type)
      return webApi.testProjectWebhook(projectId, type)
    },
    onSuccess: (result, type) => {
      setTestResults((prev) => ({ ...prev, [type]: result }))
      setTestingType(null)
    },
    onError: (err, type) => {
      setTestResults((prev) => ({
        ...prev,
        [type]: {
          ok: false,
          url: "",
          httpStatus: null,
          durationMs: 0,
          responseBody: null,
          signature: "",
          error: err instanceof Error ? err.message : "Test delivery failed",
        },
      }))
      setTestingType(null)
    },
  })

  const handleSave = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const webhook: NonNullable<Parameters<typeof webApi.updateProject>[1]["webhook"]> = {}
    if (invoiceWebhookUrl.trim()) {
      webhook[WebhookType.Invoice] = {
        url: invoiceWebhookUrl.trim(),
        events: invoiceEvents.length > 0 ? invoiceEvents : DEFAULT_INVOICE_EVENTS,
      }
    }
    if (chargeWebhookUrl.trim()) {
      webhook[WebhookType.Charge] = {
        url: chargeWebhookUrl.trim(),
        events: chargeEvents.length > 0 ? chargeEvents : ALL_CHARGE_EVENTS,
      }
    }

    updateMutation.mutate({
      name: name.trim(),
      tolerancePercent: Number(tolerancePercent) || 0,
      minPriceInUsd: Number(minPriceInUsd) || 0,
      webhook,
    })
  }

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Clipboard unavailable
    }
  }

  if (isLoading) {
    return (
      <div className="text-muted-foreground flex items-center gap-3 py-16 text-sm">
        <Loader2 className="text-primary h-4 w-4 animate-spin" />
        Loading project...
      </div>
    )
  }

  if (isError || !data) {
    return (
      <div className="space-y-4">
        <Link
          href="/admin/projects"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-xs"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Projects
        </Link>
        <p className="text-destructive text-sm">Project not found.</p>
      </div>
    )
  }

  const renderTestResult = (type: WebhookType) => {
    const res = testResults[type]
    if (!res) return null
    return (
      <div
        className={`mt-2 rounded-xl border p-3 text-xs ${
          res.ok
            ? "border-emerald-600/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
            : "border-rose-600/25 bg-rose-500/10 text-rose-700 dark:text-rose-300"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
          <span>
            {res.ok ? "Delivered" : "Failed"}
            {res.httpStatus !== null ? ` · HTTP ${res.httpStatus}` : ""} · {res.durationMs} ms
          </span>
          {res.signature ? (
            <span className="text-muted-foreground font-mono text-[11px]">sig: {res.signature.slice(0, 16)}...</span>
          ) : null}
        </div>
        {res.error ? <p className="mt-1 font-mono text-[11px]">{res.error}</p> : null}
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/admin/projects"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-xs"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Projects
        </Link>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-foreground text-xl font-semibold">{data.name}</h1>
            <CopyableAddress
              value={data.id}
              truncate={false}
              label="project ID"
              className="text-muted-foreground -ml-1.5 mt-1"
            />
          </div>

          <button
            type="button"
            disabled={updateMutation.isPending}
            onClick={() => updateMutation.mutate({ rotateSecret: true })}
            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-600/30 bg-amber-500/10 px-3.5 py-2 text-xs font-medium text-amber-800 transition hover:bg-amber-500/20 dark:text-amber-300"
          >
            <KeyRound className="h-3.5 w-3.5" />
            Rotate API Secret
          </button>
        </div>
      </div>

      {rotatedSecret ? (
        <div className="rounded-2xl border border-emerald-600/25 bg-emerald-500/10 p-4 text-xs">
          <p className="font-semibold text-emerald-700 dark:text-emerald-300">New API secret issued (shown once):</p>
          <div className="border-border bg-background text-foreground mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 font-mono">
            <span className="break-all">
              {data.id}:{rotatedSecret}
            </span>
            <button
              type="button"
              onClick={() => void handleCopy(`${data.id}:${rotatedSecret}`)}
              className="border-border bg-muted text-foreground hover:bg-muted/80 inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs"
            >
              {copied ? <Check className="text-success h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      ) : null}

      <form onSubmit={handleSave} className="border-border bg-card shadow-xs space-y-6 rounded-2xl border p-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label htmlFor="edit-name" className="text-foreground block text-xs font-medium">
              Project Name
            </label>
            <input
              id="edit-name"
              type="text"
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 text-sm outline-none"
            />
          </div>
          <div>
            <label htmlFor="edit-tolerance" className="text-foreground block text-xs font-medium">
              Invoice Tolerance (%)
            </label>
            <input
              id="edit-tolerance"
              type="number"
              min="0"
              max="50"
              step="0.1"
              value={tolerancePercent}
              onChange={(event) => setTolerancePercent(event.target.value)}
              className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 text-sm outline-none"
            />
          </div>
          <div>
            <label htmlFor="edit-min-usd" className="text-foreground block text-xs font-medium">
              Minimum Invoice (USD)
            </label>
            <input
              id="edit-min-usd"
              type="number"
              min="0"
              step="0.5"
              value={minPriceInUsd}
              onChange={(event) => setMinPriceInUsd(event.target.value)}
              className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 text-sm outline-none"
            />
          </div>
        </div>

        <div className="border-border space-y-5 border-t pt-5">
          <div>
            <h2 className="text-foreground text-sm font-semibold">Webhook Endpoints & Event Subscriptions</h2>
            <p className="text-muted-foreground mt-1 text-xs">
              Save a URL first, then use Send Test to verify HMAC-SHA256 signature verification on your server.
            </p>
          </div>

          <div className="border-border bg-muted/40 rounded-xl border p-4">
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-0 flex-1">
                <label htmlFor="wh-invoice" className="text-foreground block text-xs font-medium">
                  Invoice Webhook URL
                </label>
                <input
                  id="wh-invoice"
                  type="url"
                  placeholder="https://merchant.example.com/webhooks/invoice"
                  value={invoiceWebhookUrl}
                  onChange={(event) => setInvoiceWebhookUrl(event.target.value)}
                  className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 text-sm outline-none"
                />
              </div>
              <button
                type="button"
                disabled={!data.webhook?.[WebhookType.Invoice]?.url || testingType !== null}
                onClick={() => testWebhookMutation.mutate(WebhookType.Invoice)}
                className="border-primary/30 bg-primary/10 text-primary hover:bg-primary/15 inline-flex h-10 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-medium disabled:opacity-40"
              >
                {testingType === WebhookType.Invoice ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Send Test
              </button>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {ALL_INVOICE_EVENTS.map((ev) => (
                <label
                  key={ev}
                  className="border-border bg-card text-foreground inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={invoiceEvents.includes(ev)}
                    onChange={() => setInvoiceEvents((prev) => toggleInList(prev, ev))}
                    className="accent-primary"
                  />
                  <span className="font-mono text-[11px]">{ev}</span>
                </label>
              ))}
            </div>
            {renderTestResult(WebhookType.Invoice)}
          </div>

          <div className="border-border bg-muted/40 rounded-xl border p-4">
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-0 flex-1">
                <label htmlFor="wh-charge" className="text-foreground block text-xs font-medium">
                  Charge Webhook URL
                </label>
                <input
                  id="wh-charge"
                  type="url"
                  placeholder="https://merchant.example.com/webhooks/charge"
                  value={chargeWebhookUrl}
                  onChange={(event) => setChargeWebhookUrl(event.target.value)}
                  className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 text-sm outline-none"
                />
              </div>
              <button
                type="button"
                disabled={!data.webhook?.[WebhookType.Charge]?.url || testingType !== null}
                onClick={() => testWebhookMutation.mutate(WebhookType.Charge)}
                className="border-primary/30 bg-primary/10 text-primary hover:bg-primary/15 inline-flex h-10 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-medium disabled:opacity-40"
              >
                {testingType === WebhookType.Charge ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Send Test
              </button>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {ALL_CHARGE_EVENTS.map((ev) => (
                <label
                  key={ev}
                  className="border-border bg-card text-foreground inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={chargeEvents.includes(ev)}
                    onChange={() => setChargeEvents((prev) => toggleInList(prev, ev))}
                    className="accent-primary"
                  />
                  <span className="font-mono text-[11px]">{ev}</span>
                </label>
              ))}
            </div>
            {renderTestResult(WebhookType.Charge)}
          </div>
        </div>

        <div className="flex items-center justify-between pt-2">
          {savedBanner ? <span className="text-success text-xs font-medium">Changes saved.</span> : <span />}
          <button
            type="submit"
            disabled={updateMutation.isPending}
            className="bg-primary text-primary-foreground hover:bg-primary-hover inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-medium transition disabled:opacity-60"
          >
            <Save className="h-3.5 w-3.5" />
            Save Settings
          </button>
        </div>
      </form>
    </div>
  )
}
