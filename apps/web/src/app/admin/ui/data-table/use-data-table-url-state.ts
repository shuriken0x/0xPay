"use client"

import { OrderValue } from "@share"
import { isEqual, omit } from "lodash-es"
import { createParser, parseAsInteger, useQueryStates } from "nuqs"
import qs from "qs"
import { useCallback, useMemo } from "react"
import {
  type DataTableSort,
  type DataTableUrlState,
  type DataTableUrlStateOptions,
  DEFAULT_LIMIT_OPTIONS,
} from "./data-table.types"

export function useDataTableUrlState<TFilter extends object, TSort extends string>(
  options: DataTableUrlStateOptions<TFilter, TSort>,
): DataTableUrlState<TFilter, TSort> {
  const {
    filterSchema,
    defaultFilter = {},
    persistentFilter = {},
    sortableFields,
    defaultSort,
    limitOptions = DEFAULT_LIMIT_OPTIONS,
    defaultLimit = limitOptions[1] ?? limitOptions[0] ?? 20,
  } = options

  const parsers = useMemo(() => {
    const sortParser = createParser<DataTableSort<TSort>>({
      parse: (raw) => {
        const separatorIndex = raw.lastIndexOf(":")
        if (separatorIndex <= 0) return null
        const field = raw.slice(0, separatorIndex)
        const order = raw.slice(separatorIndex + 1)
        const isValidField = (sortableFields as readonly string[]).includes(field)
        const isValidOrder = order === OrderValue.ASC || order === OrderValue.DESC
        if (!isValidField || !isValidOrder) return null
        return { field: field as TSort, order }
      },
      serialize: (value) => `${value.field}:${value.order}`,
      eq: (a, b) => a.field === b.field && a.order === b.order,
    }).withDefault(defaultSort)

    const filterParser = createParser<Partial<TFilter>>({
      parse: (raw) => {
        if (!raw) return null
        const parsed = filterSchema.safeParse(qs.parse(raw))
        if (!parsed.success) return null
        return parsed.data as Partial<TFilter>
      },
      serialize: (value) => {
        const entries = Object.entries(value).filter(([, v]) => v !== undefined && v !== null && v !== "")
        if (entries.length === 0) return ""
        return qs.stringify(Object.fromEntries(entries), { skipNulls: true })
      },
      eq: isEqual,
    }).withDefault({} as Partial<TFilter>)

    return {
      page: parseAsInteger.withDefault(1),
      limit: parseAsInteger.withDefault(defaultLimit),
      sort: sortParser,
      filter: filterParser,
    }
  }, [filterSchema, sortableFields, defaultSort, defaultLimit])

  const [state, setState] = useQueryStates(parsers, {
    history: "replace",
    scroll: false,
    clearOnDefault: true,
  })

  const page = state.page < 1 ? 1 : state.page

  const limit = useMemo(
    () => ((limitOptions as readonly number[]).includes(state.limit) ? state.limit : defaultLimit),
    [state.limit, limitOptions, defaultLimit],
  )

  const filter = useMemo<TFilter>(() => {
    const persistentKeys = Object.keys(persistentFilter)
    const cleanUrlFilter = omit(state.filter, persistentKeys)
    return { ...defaultFilter, ...cleanUrlFilter, ...persistentFilter } as TFilter
  }, [state.filter, defaultFilter, persistentFilter])

  const sort = state.sort

  const hasActiveFilters = useMemo(() => {
    const persistentKeys = Object.keys(persistentFilter)
    return !isEqual(omit(filter, persistentKeys), defaultFilter)
  }, [filter, defaultFilter, persistentFilter])

  const setPage = useCallback(
    (nextPage: number) => {
      void setState({ page: nextPage < 1 ? 1 : nextPage })
    },
    [setState],
  )

  const setLimit = useCallback(
    (nextLimit: number) => {
      void setState({ page: 1, limit: nextLimit })
    },
    [setState],
  )

  const setFilter = useCallback(
    (patchValue: Partial<TFilter>) => {
      const persistentKeys = Object.keys(persistentFilter)
      const merged = omit({ ...filter, ...patchValue, ...persistentFilter }, persistentKeys)
      const cleaned = Object.fromEntries(
        Object.entries(merged).filter(([, v]) => v !== undefined && v !== null && v !== ""),
      ) as Partial<TFilter>

      void setState({ page: 1, filter: Object.keys(cleaned).length > 0 ? cleaned : null })
    },
    [filter, persistentFilter, setState],
  )

  const resetFilter = useCallback(() => {
    void setState({ page: 1, filter: null })
  }, [setState])

  const setSort = useCallback(
    (field: TSort) => {
      if (sort.field !== field) {
        void setState({ page: 1, sort: { field, order: OrderValue.DESC } })
        return
      }
      void setState({
        page: 1,
        sort: { field, order: sort.order === OrderValue.DESC ? OrderValue.ASC : OrderValue.DESC },
      })
    },
    [sort, setState],
  )

  return { page, limit, setPage, setLimit, filter, setFilter, resetFilter, hasActiveFilters, sort, setSort }
}
