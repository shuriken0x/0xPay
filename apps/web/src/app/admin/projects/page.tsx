"use client"

import { type AdminProjectItem, webApi } from "@/lib/api"
import { OrderValue } from "@share"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Check, Copy, Plus, Settings2 } from "lucide-react"
import Link from "next/link"
import { type FormEvent, Suspense, useState } from "react"
import { z } from "zod"
import { createDataTable, DataTableClearFiltersButton, DataTableSearchInput } from "../ui/data-table"
import { AdminPageHeader } from "../ui/shell/admin-page-header"

const projectsFilterSchema = z.object({
  search: z.string().optional(),
})

type ProjectsFilter = z.output<typeof projectsFilterSchema>
type ProjectsSort = "createdAt" | "name"

const ProjectsTable = createDataTable<AdminProjectItem, ProjectsFilter, ProjectsSort>({
  queryKey: "admin-projects",
  filterSchema: projectsFilterSchema,
  sortableFields: ["createdAt", "name"],
  defaultSort: { field: "createdAt", order: OrderValue.DESC },
  fetcher: ({ page, limit, filter, sort }) => webApi.listProjects({ page, limit, filter, sort }),
  routes: {
    update: (row) => `/admin/projects/${row.id}`,
  },
  columns: ({ createSortableHeader }) => [
    {
      accessorKey: "name",
      header: createSortableHeader("name", "Name"),
      cell: (info) => (
        <Link
          href={`/admin/projects/${info.row.original.id}`}
          className="text-foreground hover:text-primary font-medium hover:underline"
        >
          {String(info.getValue())}
        </Link>
      ),
    },
    {
      accessorKey: "secretPreview",
      header: "API Secret",
      cell: (info) => <span className="text-muted-foreground font-mono text-xs">{String(info.getValue())}</span>,
    },
    {
      id: "invoiceConfig",
      header: "Invoice Rules",
      cell: (info) => {
        const { tolerancePercent, minPriceInUsd } = info.row.original.invoice
        return (
          <span className="text-muted-foreground text-xs">
            ±{tolerancePercent}% · min ${minPriceInUsd}
          </span>
        )
      },
    },
    {
      id: "actions",
      header: "",
      size: 110,
      cell: (info) => (
        <Link
          href={`/admin/projects/${info.row.original.id}`}
          className="border-border bg-muted text-foreground hover:bg-muted/80 inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium"
        >
          <Settings2 className="h-3.5 w-3.5" />
          Configure
        </Link>
      ),
    },
  ],
})

function ProjectsTableContent() {
  const { filter, setFilter, resetFilter, hasActiveFilters } = ProjectsTable.useDataTableContext()

  return (
    <>
      <ProjectsTable.Toolbar>
        <DataTableSearchInput
          value={filter.search}
          onChange={(search) => setFilter({ search })}
          placeholder="Search by name or project ID..."
          ariaLabel="Search projects"
        />
        <DataTableClearFiltersButton visible={hasActiveFilters} onReset={resetFilter} />
      </ProjectsTable.Toolbar>
      <ProjectsTable.Table emptyLabel="No projects found. Create your first project above." />
      <ProjectsTable.Footer />
    </>
  )
}

export default function AdminProjectsPage() {
  const queryClient = useQueryClient()
  const [name, setName] = useState("")
  const [tolerancePercent, setTolerancePercent] = useState("1")
  const [minPriceInUsd, setMinPriceInUsd] = useState("1")
  const [createdProject, setCreatedProject] = useState<AdminProjectItem | null>(null)
  const [copiedSecret, setCopiedSecret] = useState(false)

  const createMutation = useMutation({
    mutationFn: () =>
      webApi.createProject({
        name: name.trim(),
        tolerancePercent: Number(tolerancePercent) || 1,
        minPriceInUsd: Number(minPriceInUsd) || 1,
      }),
    onSuccess: (project) => {
      setCreatedProject(project)
      setName("")
      void queryClient.invalidateQueries({ queryKey: ["data-table", "admin-projects"] })
      void queryClient.invalidateQueries({ queryKey: ["admin", "overview"] })
    },
  })

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!name.trim()) return
    createMutation.mutate()
  }

  const handleCopyCredentials = async (credentials: string) => {
    try {
      await navigator.clipboard.writeText(credentials)
      setCopiedSecret(true)
      window.setTimeout(() => setCopiedSecret(false), 1800)
    } catch {
      // Clipboard unavailable
    }
  }

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Projects"
        description="Isolated merchant scopes with dedicated Basic Auth credentials, webhook settings, and invoice rules."
      />

      <form
        onSubmit={handleSubmit}
        className="border-border bg-card shadow-xs grid grid-cols-1 gap-3 rounded-2xl border p-5 sm:grid-cols-12 sm:items-end"
      >
        <div className="sm:col-span-5">
          <label htmlFor="new-project-name" className="text-foreground block text-xs font-medium">
            New Project Name
          </label>
          <input
            id="new-project-name"
            type="text"
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Merchant Storefront"
            className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3.5 text-sm outline-none"
          />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="new-project-tolerance" className="text-foreground block text-xs font-medium">
            Tolerance %
          </label>
          <input
            id="new-project-tolerance"
            type="number"
            min="0"
            max="50"
            step="0.1"
            value={tolerancePercent}
            onChange={(event) => setTolerancePercent(event.target.value)}
            className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 text-sm outline-none"
          />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="new-project-min-usd" className="text-foreground block text-xs font-medium">
            Min USD
          </label>
          <input
            id="new-project-min-usd"
            type="number"
            min="0"
            step="0.5"
            value={minPriceInUsd}
            onChange={(event) => setMinPriceInUsd(event.target.value)}
            className="border-input bg-background text-foreground focus:border-primary mt-1.5 h-10 w-full rounded-xl border px-3 text-sm outline-none"
          />
        </div>
        <div className="sm:col-span-3">
          <button
            type="submit"
            disabled={createMutation.isPending}
            className="bg-primary text-primary-foreground hover:bg-primary-hover inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl px-4 text-xs font-medium transition disabled:opacity-60"
          >
            <Plus className="h-4 w-4" />
            Create Project
          </button>
        </div>
      </form>

      {createdProject?.secret ? (
        <div className="rounded-2xl border border-emerald-600/25 bg-emerald-500/10 p-4 text-xs">
          <p className="font-semibold text-emerald-700 dark:text-emerald-300">
            Project created — copy the API secret now (shown once):
          </p>
          <div className="border-border bg-background text-foreground mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 font-mono">
            <span className="break-all">
              {createdProject.id}:{createdProject.secret}
            </span>
            <button
              type="button"
              onClick={() => void handleCopyCredentials(`${createdProject.id}:${createdProject.secret ?? ""}`)}
              className="border-border bg-muted text-foreground hover:bg-muted/80 inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs"
            >
              {copiedSecret ? <Check className="text-success h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedSecret ? "Copied" : "Copy Secret"}
            </button>
          </div>
        </div>
      ) : null}

      <Suspense fallback={null}>
        <ProjectsTable.Provider>
          <ProjectsTableContent />
        </ProjectsTable.Provider>
      </Suspense>
    </div>
  )
}
