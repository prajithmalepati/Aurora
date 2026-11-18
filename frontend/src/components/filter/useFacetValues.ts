import { useEffect, useState } from "react"
import { api } from "@/lib/api"
import type { ApiResponse } from "@/types"

export interface FacetValue { value: string | number; count: number }

export type FacetState =
  | { status: "idle" | "loading"; values: FacetValue[] }
  | { status: "ready"; values: FacetValue[] }
  | { status: "error"; values: FacetValue[] }

/** Distinct values (with song counts) for a facetable field, fetched fresh each time it is asked for. */
export function useFacetValues(field: string | null): FacetState {
  const [state, setState] = useState<{ field: string | null; result: FacetState }>({
    field: null,
    result: { status: "idle", values: [] },
  })

  useEffect(() => {
    if (!field) return
    let cancelled = false
    api
      .get<ApiResponse<FacetValue[]>>(`/facets?field=${encodeURIComponent(field)}`)
      .then((res) => {
        if (!cancelled) setState({ field, result: { status: "ready", values: res.data } })
      })
      .catch(() => {
        if (!cancelled) setState({ field, result: { status: "error", values: [] } })
      })
    return () => { cancelled = true }
  }, [field])

  if (!field) return { status: "idle", values: [] }
  return state.field === field ? state.result : { status: "loading", values: [] }
}
