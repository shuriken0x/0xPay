"use client"

import { TokenIcon } from "@/components/token-asset-badge"
import { webApi } from "@/lib/api"
import { Blockchain, BlockchainFormat, TokenService } from "@share"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CheckCircle2, Loader2, RefreshCw, RotateCcw, XCircle } from "lucide-react"
import { type FormEvent, useState } from "react"
import { AdminPageHeader } from "../ui/shell/admin-page-header"

export default function AdminNetworksPage() {
  const queryClient = useQueryClient()
  const [rescanChain, setRescanChain] = useState<Blockchain>(Blockchain.Ethereum)
  const [fromHeight, setFromHeight] = useState("0")
  const [toHeight, setToHeight] = useState("0")
  const [rescanMessage, setRescanMessage] = useState<string | null>(null)

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["admin", "networks"],
    queryFn: () => webApi.listNetworks(),
    refetchInterval: 30_000,
  })

  const rescanMutation = useMutation({
    mutationFn: () =>
      webApi.rescanNetwork({
        blockchain: rescanChain,
        fromHeight: Number(fromHeight),
        toHeight: Number(toHeight),
      }),
    onSuccess: (res) => {
      setRescanMessage(
        `Rescanned ${BlockchainFormat[res.blockchain] ?? res.blockchain} blocks #${res.fromHeight}–#${res.toHeight}: observed ${res.depositsObserved}, created ${res.depositsCreated}.`,
      )
      void queryClient.invalidateQueries({ queryKey: ["admin", "networks"] })
      void queryClient.invalidateQueries({ queryKey: ["data-table", "admin-transactions"] })
    },
    onError: (err) => {
      setRescanMessage(err instanceof Error ? err.message : "Rescan failed")
    },
  })

  const handleRescan = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setRescanMessage(null)
    rescanMutation.mutate()
  }

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Networks & Block Indexer"
        description="Live adapter registration, RPC height, indexed cursor lag, and manual historical range rescan across all 15 supported blockchains."
        actions={
          <button
            type="button"
            onClick={() => void refetch()}
            className="border-border bg-card text-foreground hover:bg-muted inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "text-primary animate-spin" : ""}`} />
            Refresh
          </button>
        }
      />

      <form
        onSubmit={handleRescan}
        className="border-border bg-card shadow-xs grid grid-cols-1 gap-3 rounded-2xl border p-5 sm:grid-cols-12 sm:items-end"
      >
        <div className="sm:col-span-4">
          <label htmlFor="rescan-chain" className="text-foreground block text-xs font-medium">
            Rescan Blockchain
          </label>
          <select
            id="rescan-chain"
            value={rescanChain}
            onChange={(e) => setRescanChain(e.target.value as Blockchain)}
            className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 text-sm outline-none"
          >
            {Object.values(Blockchain).map((c) => (
              <option key={c} value={c}>
                {BlockchainFormat[c] ?? c}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="rescan-from" className="text-foreground block text-xs font-medium">
            From Block
          </label>
          <input
            id="rescan-from"
            type="number"
            min="0"
            value={fromHeight}
            onChange={(e) => setFromHeight(e.target.value)}
            className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 font-mono text-sm outline-none"
          />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="rescan-to" className="text-foreground block text-xs font-medium">
            To Block
          </label>
          <input
            id="rescan-to"
            type="number"
            min="0"
            value={toHeight}
            onChange={(e) => setToHeight(e.target.value)}
            className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 font-mono text-sm outline-none"
          />
        </div>
        <div className="sm:col-span-4">
          <button
            type="submit"
            disabled={rescanMutation.isPending}
            className="bg-primary text-primary-foreground hover:bg-primary-hover inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl px-4 text-xs font-medium disabled:opacity-60"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Rescan Block Range
          </button>
        </div>
      </form>

      {rescanMessage ? (
        <div className="border-border bg-card text-foreground rounded-xl border px-4 py-2.5 text-xs">
          {rescanMessage}
        </div>
      ) : null}

      {isLoading ? (
        <div className="text-muted-foreground flex items-center gap-2 py-10 text-sm">
          <Loader2 className="text-primary h-4 w-4 animate-spin" />
          Checking blockchain adapters...
        </div>
      ) : (
        <div className="border-border bg-card shadow-xs overflow-x-auto rounded-2xl border">
          <table className="w-full text-left text-xs">
            <thead className="border-border bg-muted/60 text-muted-foreground border-b">
              <tr>
                <th className="px-4 py-3 font-semibold uppercase tracking-wider">Blockchain</th>
                <th className="px-4 py-3 font-semibold uppercase tracking-wider">Family</th>
                <th className="px-4 py-3 font-semibold uppercase tracking-wider">Adapter</th>
                <th className="px-4 py-3 font-semibold uppercase tracking-wider">RPC Tip</th>
                <th className="px-4 py-3 font-semibold uppercase tracking-wider">Indexed Cursor</th>
                <th className="px-4 py-3 font-semibold uppercase tracking-wider">Lag</th>
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {(data ?? []).map((item) => {
                const nativeToken = TokenService.getNativeToken(item.blockchain)
                return (
                  <tr key={item.blockchain} className="hover:bg-muted/40">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <TokenIcon token={nativeToken} size={24} />
                        <span className="text-foreground font-medium">
                          {BlockchainFormat[item.blockchain] ?? item.blockchain}
                        </span>
                      </div>
                    </td>
                    <td className="text-muted-foreground px-4 py-3 font-mono uppercase">{item.family}</td>
                    <td className="px-4 py-3">
                      {item.registered ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-600/20 bg-emerald-500/10 px-2.5 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" />
                          Active
                        </span>
                      ) : (
                        <span className="border-border bg-muted text-muted-foreground inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-medium">
                          <XCircle className="h-3 w-3" />
                          Disabled
                        </span>
                      )}
                    </td>
                    <td className="text-foreground px-4 py-3 font-mono">
                      {item.rpcHeight !== null ? `#${item.rpcHeight}` : item.error ? item.error : "—"}
                    </td>
                    <td className="text-foreground px-4 py-3 font-mono">
                      {item.lastIndexedHeight !== null ? `#${item.lastIndexedHeight}` : "—"}
                    </td>
                    <td className="text-muted-foreground px-4 py-3 font-mono">
                      {item.lag !== null ? `${item.lag} blocks` : "—"}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
