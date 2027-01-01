"use client"

import { type AdminWebhookItem, webApi } from "@/lib/api"
import { OrderValue } from "@share"
import { WebhookStatus, WebhookType } from "@share/entities"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { History, Loader2, RotateCw, X } from "lucide-react"
import { createContext, Suspense, useContext, useState } from "react"
import { z } from "zod"
import {
  type BadgeVariant,
  createDataTable,
  DataTableClearFiltersButton,
  DataTableColumns,
  DataTableFilterSelect,
  DataTableSearchInput,
} from "../ui/data-table"
import { AdminPageHeader } from "../ui/shell/admin-page-header"

const webhooksFilterSchema = z.object({
  search: z.string().optional(),
  status: z.enum(WebhookStatus).optional(),
  type: z.enum(WebhookType).optional(),
})

type WebhooksFilter = z.output<typeof webhooksFilterSchema>
type WebhooksSort = "createdAt" | "attempts"

interface WebhookActionsContextValue {
  selected: AdminWebhookItem | null
  selectWebhook: (item: AdminWebhookItem | null) => void
  replayId: string | null
  replayWebhook: (item: AdminWebhookItem) => void
}

const WebhookActionsContext = createContext<WebhookActionsContextValue | null>(null)

function useWebhookActions(): WebhookActionsContextValue {
  const ctx = useContext(WebhookActionsContext)
  if (!ctx) {
    throw new Error("useWebhookActions must be used inside WebhookActionsContext")
  }
  return ctx
}

function WebhookRowActions({ item }: { item: AdminWebhookItem }) {
  const { selectWebhook, replayId, replayWebhook } = useWebhookActions()
  const isReplaying = replayId === item.id
  return (
    <div className="flex items-center gap-1.5 whitespace-nowrap">
      <button
        type="button"
        onClick={() => selectWebhook(item)}
        className="border-border bg-muted text-foreground hover:bg-muted/80 inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition"
      >
        <History className="h-3.5 w-3.5" />
        Deliveries
      </button>
      <button
        type="button"
        disabled={isReplaying}
        onClick={() => replayWebhook(item)}
        className="border-primary/30 bg-primary/10 text-primary hover:bg-primary/15 inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition disabled:opacity-50 dark:text-blue-300"
      >
        {isReplaying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCw className="h-3.5 w-3.5" />}
        Replay
      </button>
    </div>
  )
}

function webhookStatusVariant(status: string): BadgeVariant {
  switch (status) {
    case WebhookStatus.Delivered:
      return "success"
    case WebhookStatus.Abandoned:
      return "destructive"
    default:
      return "warning"
  }
}

const WebhooksTable = createDataTable<AdminWebhookItem, WebhooksFilter, WebhooksSort>({
  queryKey: "admin-webhooks",
  filterSchema: webhooksFilterSchema,
  sortableFields: ["createdAt", "attempts"],
  defaultSort: { field: "createdAt", order: OrderValue.DESC },
  fetcher: ({ page, limit, filter, sort }) => webApi.listWebhooks({ page, limit, filter, sort }),
  columns: ({ createSortableHeader }) => [
    {
      accessorKey: "event",
      header: "Event",
      cell: (info) => (
        <div className="flex flex-col">
          <span className="text-foreground font-mono text-xs font-medium">{String(info.getValue())}</span>
          <span className="text-muted-foreground text-[11px] capitalize">{info.row.original.type}</span>
        </div>
      ),
    },
    DataTableColumns.createBadgeColumn<AdminWebhookItem, string>({
      accessorKey: "status",
      label: "Status",
      size: 115,
      variant: webhookStatusVariant,
    }),
    {
      accessorKey: "attempts",
      header: createSortableHeader("attempts", "Tries"),
      size: 75,
      cell: (info) => <span className="text-muted-foreground font-mono text-xs">{String(info.getValue())}</span>,
    },
    {
      accessorKey: "lastError",
      header: "Last Error",
      cell: (info) => {
        const err = info.getValue() as string | null
        return err ? (
          <span className="text-destructive block max-w-[180px] truncate text-xs" title={err}>
            {err}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )
      },
    },
    {
      id: "actions",
      header: "Actions",
      size: 185,
      cell: (info) => <WebhookRowActions item={info.row.original} />,
    },
  ],
})

const STATUS_OPTIONS = Object.values(WebhookStatus).map((v) => ({ value: v, label: v }))
const TYPE_OPTIONS = [WebhookType.Invoice, WebhookType.Charge].map((v) => ({ value: v, label: v }))

function WebhookDeliveriesPanel({
  webhook,
  onClose,
  onReplay,
  isReplaying,
}: {
  webhook: AdminWebhookItem
  onClose: () => void
  onReplay: () => void
  isReplaying: boolean
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["admin", "webhook-deliveries", webhook.id],
    queryFn: () => webApi.listWebhookDeliveries(webhook.id),
  })

  return (
    <section className="border-border bg-card shadow-xs mb-6 rounded-2xl border p-5">
      <div className="border-border flex flex-wrap items-center justify-between gap-3 border-b pb-3">
        <div>
          <h2 className="text-foreground text-sm font-semibold">Delivery Attempts · {webhook.event}</h2>
          <p className="text-muted-foreground mt-0.5 font-mono text-xs">{webhook.id}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isReplaying}
            onClick={onReplay}
            className="bg-primary text-primary-foreground hover:bg-primary-hover inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium disabled:opacity-50"
          >
            {isReplaying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCw className="h-3.5 w-3.5" />}
            Replay Now
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close delivery attempts panel"
            className="border-border bg-muted text-muted-foreground hover:text-foreground inline-flex items-center justify-center rounded-xl border p-1.5"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="text-muted-foreground flex items-center gap-2 py-6 text-xs">
          <Loader2 className="text-primary h-4 w-4 animate-spin" />
          Loading delivery attempts...
        </div>
      ) : isError ? (
        <p className="text-destructive py-4 text-xs">Failed to load delivery attempts.</p>
      ) : !data || data.length === 0 ? (
        <p className="text-muted-foreground py-4 text-xs">No HTTP delivery attempts logged yet.</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-border text-muted-foreground border-b">
                <th className="py-2 pr-4 font-semibold uppercase tracking-wider">Attempt</th>
                <th className="py-2 pr-4 font-semibold uppercase tracking-wider">HTTP Status</th>
                <th className="py-2 pr-4 font-semibold uppercase tracking-wider">Latency</th>
                <th className="py-2 pr-4 font-semibold uppercase tracking-wider">Response / Error</th>
                <th className="py-2 font-semibold uppercase tracking-wider">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {data.map((attempt) => (
                <tr key={attempt.id}>
                  <td className="text-foreground py-2.5 pr-4 font-mono">#{attempt.attempt}</td>
                  <td className="py-2.5 pr-4 font-mono">
                    {attempt.httpStatus !== null ? (
                      <span
                        className={
                          attempt.httpStatus >= 200 && attempt.httpStatus < 300 ? "text-success" : "text-destructive"
                        }
                      >
                        {attempt.httpStatus}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="text-muted-foreground py-2.5 pr-4 font-mono">{attempt.durationMs} ms</td>
                  <td className="text-foreground max-w-md py-2.5 pr-4 font-mono">
                    <span className="block truncate" title={attempt.error ?? attempt.responseBody ?? ""}>
                      {attempt.error ? (
                        <span className="text-destructive">{attempt.error}</span>
                      ) : (
                        (attempt.responseBody ?? "—")
                      )}
                    </span>
                  </td>
                  <td className="text-muted-foreground py-2.5 font-mono">
                    {new Date(attempt.createdAt).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function WebhooksTableContent() {
  const { filter, setFilter, resetFilter, hasActiveFilters } = WebhooksTable.useDataTableContext()
  const { selected, selectWebhook, replayId, replayWebhook } = useWebhookActions()

  return (
    <>
      {selected ? (
        <WebhookDeliveriesPanel
          webhook={selected}
          onClose={() => selectWebhook(null)}
          onReplay={() => replayWebhook(selected)}
          isReplaying={replayId === selected.id}
        />
      ) : null}

      <WebhooksTable.Toolbar>
        <DataTableSearchInput
          value={filter.search}
          onChange={(search) => setFilter({ search })}
          placeholder="Search event, ID, or error..."
          ariaLabel="Search webhooks"
        />
        <DataTableFilterSelect
          label="Statuses"
          value={filter.status}
          options={STATUS_OPTIONS}
          onChange={(status) => setFilter({ status: status as WebhookStatus | undefined })}
        />
        <DataTableFilterSelect
          label="Types"
          value={filter.type}
          options={TYPE_OPTIONS}
          onChange={(type) => setFilter({ type: type as WebhookType | undefined })}
        />
        <DataTableClearFiltersButton visible={hasActiveFilters} onReset={resetFilter} />
      </WebhooksTable.Toolbar>
      <WebhooksTable.Table emptyLabel="No webhook deliveries logged yet." />
      <WebhooksTable.Footer />
    </>
  )
}

export default function AdminWebhooksPage() {
  const queryClient = useQueryClient()
  const [selected, setSelected] = useState<AdminWebhookItem | null>(null)
  const [replayBanner, setReplayBanner] = useState<string | null>(null)

  const replayMutation = useMutation({
    mutationFn: (item: AdminWebhookItem) => webApi.replayWebhook(item.id),
    onSuccess: (res) => {
      setReplayBanner(`Webhook ${res.webhookId} replayed (status: ${res.status}).`)
      void queryClient.invalidateQueries({ queryKey: ["data-table", "admin-webhooks"] })
      void queryClient.invalidateQueries({ queryKey: ["admin", "webhook-deliveries", res.webhookId] })
    },
    onError: (err) => {
      setReplayBanner(err instanceof Error ? err.message : "Failed to replay webhook.")
    },
  })

  return (
    <WebhookActionsContext.Provider
      value={{
        selected,
        selectWebhook: setSelected,
        replayId: replayMutation.isPending ? (replayMutation.variables?.id ?? null) : null,
        replayWebhook: (item) => replayMutation.mutate(item),
      }}
    >
      <div>
        <AdminPageHeader
          title="Webhooks"
          description="HMAC-SHA256 signed webhook deliveries backed by transactional pg-boss retries, SSRF guard, and manual replay."
        />
        {replayBanner ? (
          <div className="border-primary/25 bg-primary/10 text-primary mb-4 flex items-center justify-between rounded-xl border px-4 py-2.5 text-xs">
            <span>{replayBanner}</span>
            <button type="button" onClick={() => setReplayBanner(null)} className="font-medium hover:underline">
              Dismiss
            </button>
          </div>
        ) : null}
        <Suspense fallback={null}>
          <WebhooksTable.Provider>
            <WebhooksTableContent />
          </WebhooksTable.Provider>
        </Suspense>
      </div>
    </WebhookActionsContext.Provider>
  )
}
