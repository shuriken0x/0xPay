"use client"

import { CopyableAddress } from "@/components/copyable-address"
import { TokenIcon } from "@/components/token-asset-badge"
import { type AdminEnergyFundingItem, type AdminWithdrawalItem, webApi } from "@/lib/api"
import { Blockchain, BlockchainFormat, OrderValue, Token, TokenService } from "@share"
import { TransferExecutionStatus, TransferStage } from "@share/entities"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronDown, ChevronUp, Layers, Play, Save } from "lucide-react"
import { type FormEvent, Suspense, useEffect, useState } from "react"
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

const treasuryFilterSchema = z.object({
  search: z.string().optional(),
  stage: z.enum(TransferStage).optional(),
  blockchain: z.enum(Blockchain).optional(),
})

type TreasuryFilter = z.output<typeof treasuryFilterSchema>
type TreasurySort = "createdAt"

function stageVariant(stage: string): BadgeVariant {
  if (stage === TransferStage.Finished) return "success"
  if (stage === TransferStage.InProcess) return "warning"
  return "info"
}

function transferStatusBadgeClass(status: string): string {
  if (status === TransferExecutionStatus.Completed) {
    return "border-success/30 bg-success/10 text-success"
  }
  if (status === TransferExecutionStatus.Failed) {
    return "border-destructive/30 bg-destructive/10 text-destructive"
  }
  if (status === TransferExecutionStatus.Broadcasted || status === TransferExecutionStatus.TransactionCreated) {
    return "border-warning/30 bg-warning/10 text-warning"
  }
  return "border-border bg-muted text-muted-foreground"
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—"
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

const EnergyFundingsTable = createDataTable<AdminEnergyFundingItem, TreasuryFilter, TreasurySort>({
  queryKey: "admin-energy-fundings",
  filterSchema: treasuryFilterSchema,
  sortableFields: ["createdAt"],
  defaultSort: { field: "createdAt", order: OrderValue.DESC },
  fetcher: ({ page, limit, filter, sort }) => webApi.listEnergyFundings({ page, limit, filter, sort }),
  columns: () => [
    {
      id: "asset",
      header: "Target Asset",
      cell: (info) => (
        <div className="flex items-center gap-2.5">
          <TokenIcon token={info.row.original.token as Token} size={26} />
          <div className="flex flex-col">
            <span className="text-foreground font-mono text-xs font-semibold">
              #{info.row.original.id} · {info.row.original.token}
            </span>
            <span className="text-muted-foreground text-[11px]">
              {BlockchainFormat[info.row.original.blockchain as Blockchain] ?? info.row.original.blockchain}
            </span>
          </div>
        </div>
      ),
    },
    DataTableColumns.createBadgeColumn<AdminEnergyFundingItem, string>({
      accessorKey: "stage",
      label: "Stage",
      variant: stageVariant,
    }),
    {
      id: "gasSummary",
      header: "Gas Top-Up / Fee",
      cell: (info) => {
        const row = info.row.original
        return (
          <div className="flex flex-col font-mono text-xs">
            <span className="text-foreground font-semibold">
              {row.totalAmount} {row.nativeToken}
            </span>
            <span className="text-muted-foreground text-[11px]">
              Fee: {row.totalFee} {row.nativeToken}
            </span>
          </div>
        )
      },
    },
    {
      id: "transfersSummary",
      header: "Transfers",
      cell: (info) => {
        const row = info.row.original
        return (
          <div className="flex items-center gap-1.5 text-xs">
            <span className="border-border bg-muted text-foreground rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium">
              {row.completedCount}/{row.transfersCount} done
            </span>
            {row.failedCount > 0 ? (
              <span className="border-destructive/30 bg-destructive/10 text-destructive rounded-md border px-1.5 py-0.5 text-[11px] font-medium">
                {row.failedCount} failed
              </span>
            ) : null}
          </div>
        )
      },
    },
    {
      accessorKey: "recipient",
      header: "Cold Vault",
      cell: (info) => <CopyableAddress value={String(info.getValue())} label="cold vault address" />,
    },
    {
      accessorKey: "startWithdrawalProcess",
      header: "Auto-Sweep",
      cell: (info) => <span className="text-foreground text-xs">{info.getValue() ? "Per-wallet" : "Manual"}</span>,
    },
  ],
})

const WithdrawalsTable = createDataTable<AdminWithdrawalItem, TreasuryFilter, TreasurySort>({
  queryKey: "admin-withdrawals",
  filterSchema: treasuryFilterSchema,
  sortableFields: ["createdAt"],
  defaultSort: { field: "createdAt", order: OrderValue.DESC },
  fetcher: ({ page, limit, filter, sort }) => webApi.listWithdrawals({ page, limit, filter, sort }),
  columns: () => [
    {
      id: "asset",
      header: "Swept Asset",
      cell: (info) => (
        <div className="flex items-center gap-2.5">
          <TokenIcon token={info.row.original.token as Token} size={26} />
          <div className="flex flex-col">
            <span className="text-foreground font-mono text-xs font-semibold">
              #{info.row.original.id} · {info.row.original.token}
            </span>
            <span className="text-muted-foreground text-[11px]">
              {BlockchainFormat[info.row.original.blockchain as Blockchain] ?? info.row.original.blockchain}
              {info.row.original.fundingId ? ` · Funding #${info.row.original.fundingId}` : ""}
            </span>
          </div>
        </div>
      ),
    },
    DataTableColumns.createBadgeColumn<AdminWithdrawalItem, string>({
      accessorKey: "stage",
      label: "Stage",
      variant: stageVariant,
    }),
    {
      id: "amountSummary",
      header: "Swept / Fee",
      cell: (info) => {
        const row = info.row.original
        return (
          <div className="flex flex-col font-mono text-xs">
            <span className="text-foreground font-semibold">
              {row.totalAmount} {row.token}
            </span>
            <span className="text-muted-foreground text-[11px]">
              Fee: {row.totalFee} {row.nativeToken}
            </span>
          </div>
        )
      },
    },
    {
      id: "transfersSummary",
      header: "Transfers",
      cell: (info) => {
        const row = info.row.original
        return (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="border-border bg-muted text-foreground rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium">
              {row.completedCount}/{row.transfersCount} done
            </span>
            {row.isConsolidated ? (
              <span className="border-primary/30 bg-primary/10 text-primary inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium">
                <Layers className="h-3 w-3" />
                UTXO Consolidated
              </span>
            ) : null}
            {row.failedCount > 0 ? (
              <span className="border-destructive/30 bg-destructive/10 text-destructive rounded-md border px-1.5 py-0.5 text-[11px] font-medium">
                {row.failedCount} failed
              </span>
            ) : null}
          </div>
        )
      },
    },
    {
      accessorKey: "recipient",
      header: "Recipient Vault",
      cell: (info) => <CopyableAddress value={String(info.getValue())} label="recipient vault address" />,
    },
  ],
})

const STAGE_OPTIONS = Object.values(TransferStage).map((v) => ({ value: v, label: v }))
const BLOCKCHAIN_OPTIONS = Object.values(Blockchain).map((v) => ({ value: v, label: BlockchainFormat[v] ?? v }))

function EnergyFundingsContent() {
  const { table, filter, setFilter, resetFilter, hasActiveFilters } = EnergyFundingsTable.useDataTableContext()
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const items = table.getRowModel().rows.map((row) => row.original)

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }))
  }

  return (
    <div className="space-y-5">
      <EnergyFundingsTable.Toolbar>
        <DataTableSearchInput
          value={filter.search}
          onChange={(search) => setFilter({ search })}
          placeholder="Search funding ID or recipient..."
          ariaLabel="Search energy fundings"
        />
        <DataTableFilterSelect
          label="Stages"
          value={filter.stage}
          options={STAGE_OPTIONS}
          onChange={(stage) => setFilter({ stage: stage as TransferStage | undefined })}
        />
        <DataTableFilterSelect
          label="Blockchains"
          value={filter.blockchain}
          options={BLOCKCHAIN_OPTIONS}
          onChange={(blockchain) => setFilter({ blockchain: blockchain as Blockchain | undefined })}
        />
        <DataTableClearFiltersButton visible={hasActiveFilters} onReset={resetFilter} />
      </EnergyFundingsTable.Toolbar>
      <EnergyFundingsTable.Table emptyLabel="No energy funding batches recorded yet." />
      <EnergyFundingsTable.Footer />

      {items.length > 0 ? (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-foreground text-sm font-semibold">Energy Funding Transfers Breakdown</h2>
            <span className="text-muted-foreground text-xs">
              Per-wallet delta gas top-ups reserved via clearing:energy
            </span>
          </div>

          {items.map((funding) => {
            const isOpen = expandedIds[funding.id] ?? true
            return (
              <div key={funding.id} className="border-border bg-card shadow-xs overflow-hidden rounded-2xl border">
                <div className="border-border bg-muted/40 flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
                  <div className="flex items-center gap-3">
                    <TokenIcon token={funding.token as Token} size={24} />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-foreground font-mono text-xs font-semibold">
                          Funding #{funding.id} · {funding.token} (
                          {BlockchainFormat[funding.blockchain as Blockchain] ?? funding.blockchain})
                        </span>
                        <span className="border-border bg-card text-foreground rounded-md border px-2 py-0.5 text-[11px] font-medium">
                          {funding.stage}
                        </span>
                        <span className="text-muted-foreground text-xs">
                          Target per wallet: {funding.targetAmount} {funding.nativeToken}
                        </span>
                      </div>
                      <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-3 text-[11px]">
                        <span className="inline-flex items-center gap-1">
                          Gas Tank:
                          {funding.mainWalletAddress ? (
                            <CopyableAddress value={funding.mainWalletAddress} label="gas tank address" />
                          ) : (
                            <span className="font-mono">Wallet #{funding.mainWalletId}</span>
                          )}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          Cold Vault:
                          <CopyableAddress value={funding.recipient} label="cold vault address" />
                        </span>
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleExpanded(funding.id)}
                    className="border-border bg-card text-foreground hover:bg-muted inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium"
                  >
                    {funding.transfers.length} transfer{funding.transfers.length === 1 ? "" : "s"}
                    {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </button>
                </div>

                {isOpen ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-border text-muted-foreground border-b text-[11px] uppercase">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">Target Wallet</th>
                          <th className="px-4 py-2.5 font-medium">Status</th>
                          <th className="px-4 py-2.5 font-medium">Top-Up Amount</th>
                          <th className="px-4 py-2.5 font-medium">Est. / Actual Fee</th>
                          <th className="px-4 py-2.5 font-medium">Transaction Hash</th>
                          <th className="px-4 py-2.5 font-medium">Finished</th>
                        </tr>
                      </thead>
                      <tbody className="divide-border divide-y">
                        {funding.transfers.map((tr) => (
                          <tr key={tr.id} className="hover:bg-muted/30">
                            <td className="px-4 py-2.5">
                              {tr.targetAddress ? (
                                <CopyableAddress value={tr.targetAddress} label="target wallet address" />
                              ) : (
                                <span className="font-mono">Wallet #{tr.targetWalletId}</span>
                              )}
                            </td>
                            <td className="px-4 py-2.5">
                              <span
                                className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${transferStatusBadgeClass(tr.status)}`}
                              >
                                {tr.status}
                              </span>
                              {tr.errorMessage ? (
                                <p className="text-destructive mt-1 max-w-xs truncate text-[11px]">{tr.errorMessage}</p>
                              ) : null}
                            </td>
                            <td className="text-foreground px-4 py-2.5 font-mono font-semibold">
                              {tr.amount} {funding.nativeToken}
                            </td>
                            <td className="px-4 py-2.5 font-mono">
                              <span className="text-foreground">
                                {tr.actualFee ?? tr.estimatedFee} {funding.nativeToken}
                              </span>
                              {tr.actualFee && tr.actualFee !== tr.estimatedFee ? (
                                <span className="text-muted-foreground block text-[11px]">
                                  Est: {tr.estimatedFee} {funding.nativeToken}
                                </span>
                              ) : null}
                            </td>
                            <td className="px-4 py-2.5">
                              {tr.txid ? (
                                <CopyableAddress value={tr.txid} label="funding transaction hash" />
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </td>
                            <td className="text-muted-foreground px-4 py-2.5">{formatDateTime(tr.finishedAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

function WithdrawalsContent() {
  const { table, filter, setFilter, resetFilter, hasActiveFilters } = WithdrawalsTable.useDataTableContext()
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const items = table.getRowModel().rows.map((row) => row.original)

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }))
  }

  return (
    <div className="space-y-5">
      <WithdrawalsTable.Toolbar>
        <DataTableSearchInput
          value={filter.search}
          onChange={(search) => setFilter({ search })}
          placeholder="Search sweep ID or recipient..."
          ariaLabel="Search sweeps"
        />
        <DataTableFilterSelect
          label="Stages"
          value={filter.stage}
          options={STAGE_OPTIONS}
          onChange={(stage) => setFilter({ stage: stage as TransferStage | undefined })}
        />
        <DataTableFilterSelect
          label="Blockchains"
          value={filter.blockchain}
          options={BLOCKCHAIN_OPTIONS}
          onChange={(blockchain) => setFilter({ blockchain: blockchain as Blockchain | undefined })}
        />
        <DataTableClearFiltersButton visible={hasActiveFilters} onReset={resetFilter} />
      </WithdrawalsTable.Toolbar>
      <WithdrawalsTable.Table emptyLabel="No forwarding sweeps recorded yet." />
      <WithdrawalsTable.Footer />

      {items.length > 0 ? (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-foreground text-sm font-semibold">Withdrawal / Sweep Transfers Breakdown</h2>
            <span className="text-muted-foreground text-xs">
              Double-entry clearing:sweep execution & UTXO multi-wallet consolidation
            </span>
          </div>

          {items.map((w) => {
            const isOpen = expandedIds[w.id] ?? true
            return (
              <div key={w.id} className="border-border bg-card shadow-xs overflow-hidden rounded-2xl border">
                <div className="border-border bg-muted/40 flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
                  <div className="flex items-center gap-3">
                    <TokenIcon token={w.token as Token} size={24} />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-foreground font-mono text-xs font-semibold">
                          Sweep #{w.id} · {w.totalAmount} {w.token} (
                          {BlockchainFormat[w.blockchain as Blockchain] ?? w.blockchain})
                        </span>
                        <span className="border-border bg-card text-foreground rounded-md border px-2 py-0.5 text-[11px] font-medium">
                          {w.stage}
                        </span>
                        {w.fundingId ? (
                          <span className="border-primary/30 bg-primary/10 text-primary rounded-md border px-2 py-0.5 text-[11px] font-medium">
                            Triggered by Funding #{w.fundingId}
                          </span>
                        ) : null}
                        {w.isConsolidated ? (
                          <span className="border-primary/30 bg-primary/10 text-primary inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium">
                            <Layers className="h-3 w-3" />
                            Consolidated PSBT
                          </span>
                        ) : null}
                      </div>
                      <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-3 text-[11px]">
                        <span className="inline-flex items-center gap-1">
                          Recipient Cold Vault:
                          <CopyableAddress value={w.recipient} label="recipient vault address" />
                        </span>
                        <span>
                          Total Fee: {w.totalFee} {w.nativeToken}
                        </span>
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleExpanded(w.id)}
                    className="border-border bg-card text-foreground hover:bg-muted inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium"
                  >
                    {w.transfers.length} transfer{w.transfers.length === 1 ? "" : "s"}
                    {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </button>
                </div>

                {isOpen ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-border text-muted-foreground border-b text-[11px] uppercase">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">Source Wallet(s)</th>
                          <th className="px-4 py-2.5 font-medium">Status</th>
                          <th className="px-4 py-2.5 font-medium">Swept Amount</th>
                          <th className="px-4 py-2.5 font-medium">Est. / Actual Fee</th>
                          <th className="px-4 py-2.5 font-medium">Transaction Hash</th>
                          <th className="px-4 py-2.5 font-medium">Finished</th>
                        </tr>
                      </thead>
                      <tbody className="divide-border divide-y">
                        {w.transfers.map((tr) => (
                          <tr key={tr.id} className="hover:bg-muted/30 align-top">
                            <td className="px-4 py-2.5">
                              {tr.consolidationWallets.length > 1 ? (
                                <div className="space-y-1.5">
                                  <span className="border-primary/30 bg-primary/10 text-primary inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium">
                                    <Layers className="h-3 w-3" />
                                    {tr.consolidationWallets.length} wallets consolidated into 1 tx
                                  </span>
                                  <div className="space-y-1 pl-1">
                                    {tr.consolidationWallets.map((cw) => (
                                      <div key={cw.walletId} className="flex items-center gap-2 text-[11px]">
                                        {cw.address ? (
                                          <CopyableAddress value={cw.address} label="consolidated source wallet" />
                                        ) : (
                                          <span className="font-mono">Wallet #{cw.walletId}</span>
                                        )}
                                        <span className="text-muted-foreground font-mono">
                                          ({cw.amount} {w.token})
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              ) : tr.walletAddress ? (
                                <CopyableAddress value={tr.walletAddress} label="source wallet address" />
                              ) : (
                                <span className="font-mono">Wallet #{tr.walletId}</span>
                              )}
                            </td>
                            <td className="px-4 py-2.5">
                              <span
                                className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${transferStatusBadgeClass(tr.status)}`}
                              >
                                {tr.status}
                              </span>
                              {tr.errorMessage ? (
                                <p className="text-destructive mt-1 max-w-xs truncate text-[11px]">{tr.errorMessage}</p>
                              ) : null}
                            </td>
                            <td className="text-foreground px-4 py-2.5 font-mono font-semibold">
                              {tr.amount} {w.token}
                            </td>
                            <td className="px-4 py-2.5 font-mono">
                              <span className="text-foreground">
                                {tr.actualFee ?? tr.estimatedFee} {w.nativeToken}
                              </span>
                              {tr.actualFee && tr.actualFee !== tr.estimatedFee ? (
                                <span className="text-muted-foreground block text-[11px]">
                                  Est: {tr.estimatedFee} {w.nativeToken}
                                </span>
                              ) : null}
                            </td>
                            <td className="px-4 py-2.5">
                              {tr.txid ? (
                                <CopyableAddress value={tr.txid} label="sweep transaction hash" />
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </td>
                            <td className="text-muted-foreground px-4 py-2.5">{formatDateTime(tr.finishedAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

export default function AdminTreasuryPage() {
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<"rules" | "energy" | "sweeps">("rules")
  const [selectedChain, setSelectedChain] = useState<Blockchain>(Blockchain.Ethereum)
  const availableTokens = Object.keys(TokenService.networks[selectedChain]) as Token[]
  const [selectedToken, setSelectedToken] = useState<Token>(Token.USDT)
  const [coldWallet, setColdWallet] = useState("")
  const [enabled, setEnabled] = useState(true)
  const [minWalletUsd, setMinWalletUsd] = useState("20")
  const [minTotalUsd, setMinTotalUsd] = useState("100")
  const [maxFeePercent, setMaxFeePercent] = useState("10")
  const [savedNotice, setSavedNotice] = useState(false)
  const [cycleResult, setCycleResult] = useState<string | null>(null)

  const settingsQuery = useQuery({
    queryKey: ["admin", "treasury", "settings"],
    queryFn: () => webApi.getTreasurySettings(),
  })

  useEffect(() => {
    const data = settingsQuery.data
    if (!data) return
    const timer = window.setTimeout(() => {
      setColdWallet(data.coldWallets?.[selectedChain] ?? "")
      const rule = data.forwarding?.[selectedChain]?.[selectedToken]
      if (rule) {
        setEnabled(rule.enabled)
        setMinWalletUsd(rule.minWalletBalanceInUsd)
        setMinTotalUsd(rule.minTotalBalanceInUsd)
        setMaxFeePercent(String(rule.maxFeePercent ?? 10))
      }
    }, 0)
    return () => window.clearTimeout(timer)
  }, [settingsQuery.data, selectedChain, selectedToken])

  const saveMutation = useMutation({
    mutationFn: () => {
      const current = settingsQuery.data ?? {}
      return webApi.saveTreasurySettings({
        coldWallets: {
          ...current.coldWallets,
          ...(coldWallet.trim() ? { [selectedChain]: coldWallet.trim() } : {}),
        },
        forwarding: {
          ...current.forwarding,
          [selectedChain]: {
            ...(current.forwarding?.[selectedChain] ?? {}),
            [selectedToken]: {
              enabled,
              minWalletBalanceInUsd: minWalletUsd,
              minTotalBalanceInUsd: minTotalUsd,
              maxFeePercent: Number(maxFeePercent) || undefined,
            },
          },
        },
      })
    },
    onSuccess: () => {
      setSavedNotice(true)
      window.setTimeout(() => setSavedNotice(false), 2000)
      void queryClient.invalidateQueries({ queryKey: ["admin", "treasury", "settings"] })
    },
  })

  const runMutation = useMutation({
    mutationFn: () => webApi.runForwarding(),
    onSuccess: (actions) => {
      setCycleResult(
        actions.length === 0
          ? "No enabled forwarding rules matched."
          : actions.map((a) => `${a.blockchain}/${a.token}: ${a.mode} (${a.walletCount})`).join(" · "),
      )
      void queryClient.invalidateQueries({ queryKey: ["data-table", "admin-energy-fundings"] })
      void queryClient.invalidateQueries({ queryKey: ["data-table", "admin-withdrawals"] })
    },
  })

  const handleChainChange = (nextChain: Blockchain) => {
    setSelectedChain(nextChain)
    const tokens = Object.keys(TokenService.networks[nextChain]) as Token[]
    if (!tokens.includes(selectedToken)) {
      setSelectedToken(tokens[0])
    }
  }

  const handleSave = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    saveMutation.mutate()
  }

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Treasury & Forwarding"
        description="Automated dual-threshold sweeping, per-wallet delta energy funding, and multi-wallet UTXO consolidation."
        actions={
          <button
            type="button"
            disabled={runMutation.isPending}
            onClick={() => runMutation.mutate()}
            className="bg-primary text-primary-foreground hover:bg-primary-hover inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium disabled:opacity-60"
          >
            <Play className="h-3.5 w-3.5" />
            Run Forwarding Cycle
          </button>
        }
      />

      {cycleResult ? (
        <div className="border-primary/25 bg-primary/10 text-primary rounded-xl border px-4 py-2.5 text-xs">
          {cycleResult}
        </div>
      ) : null}

      <div className="border-border bg-muted inline-flex rounded-xl border p-1">
        {(
          [
            ["rules", "Forwarding Rules"],
            ["energy", "Energy Fundings"],
            ["sweeps", "Sweeps / Withdrawals"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-medium ${
              tab === id ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "rules" ? (
        <form onSubmit={handleSave} className="border-border bg-card shadow-xs space-y-5 rounded-2xl border p-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="fwd-chain" className="text-foreground block text-xs font-medium">
                Blockchain
              </label>
              <select
                id="fwd-chain"
                value={selectedChain}
                onChange={(e) => handleChainChange(e.target.value as Blockchain)}
                className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 text-sm outline-none"
              >
                {Object.values(Blockchain).map((chain) => (
                  <option key={chain} value={chain}>
                    {BlockchainFormat[chain] ?? chain}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="fwd-token" className="text-foreground block text-xs font-medium">
                Token
              </label>
              <select
                id="fwd-token"
                value={selectedToken}
                onChange={(e) => setSelectedToken(e.target.value as Token)}
                className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 text-sm outline-none"
              >
                {availableTokens.map((tok) => (
                  <option key={tok} value={tok}>
                    {tok}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="fwd-vault" className="text-foreground block text-xs font-medium">
              Cold Vault Recipient Address ({BlockchainFormat[selectedChain] ?? selectedChain})
            </label>
            <input
              id="fwd-vault"
              type="text"
              value={coldWallet}
              onChange={(e) => setColdWallet(e.target.value)}
              placeholder="0x... or bc1q... or T..."
              className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 font-mono text-xs outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="fwd-min-wallet" className="text-foreground block text-xs font-medium">
                Min Wallet Balance (USD)
              </label>
              <input
                id="fwd-min-wallet"
                type="text"
                value={minWalletUsd}
                onChange={(e) => setMinWalletUsd(e.target.value)}
                className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 text-sm outline-none"
              />
            </div>
            <div>
              <label htmlFor="fwd-min-total" className="text-foreground block text-xs font-medium">
                Min Total Aggregated (USD)
              </label>
              <input
                id="fwd-min-total"
                type="text"
                value={minTotalUsd}
                onChange={(e) => setMinTotalUsd(e.target.value)}
                className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 text-sm outline-none"
              />
            </div>
            <div>
              <label htmlFor="fwd-max-fee" className="text-foreground block text-xs font-medium">
                Max Fee-to-Value Guard (%)
              </label>
              <input
                id="fwd-max-fee"
                type="number"
                min="0"
                max="100"
                step="0.5"
                value={maxFeePercent}
                onChange={(e) => setMaxFeePercent(e.target.value)}
                className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 text-sm outline-none"
              />
            </div>
          </div>

          <label className="text-foreground flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="accent-primary h-4 w-4 rounded"
            />
            Enable automated forwarding for {selectedToken} on {BlockchainFormat[selectedChain] ?? selectedChain}
          </label>

          <div className="flex items-center justify-between pt-2">
            {savedNotice ? <span className="text-success text-xs font-medium">Forwarding rule saved.</span> : <span />}
            <button
              type="submit"
              disabled={saveMutation.isPending}
              className="bg-primary text-primary-foreground hover:bg-primary-hover inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-medium disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" />
              Save Forwarding Rule
            </button>
          </div>
        </form>
      ) : tab === "energy" ? (
        <Suspense fallback={null}>
          <EnergyFundingsTable.Provider>
            <EnergyFundingsContent />
          </EnergyFundingsTable.Provider>
        </Suspense>
      ) : (
        <Suspense fallback={null}>
          <WithdrawalsTable.Provider>
            <WithdrawalsContent />
          </WithdrawalsTable.Provider>
        </Suspense>
      )}
    </div>
  )
}
