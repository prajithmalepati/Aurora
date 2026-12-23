import { useCallback, useMemo, useState } from "react"
import { sortPlaylistSongs, type PlaylistSortField, type Sortable, type SortOrder } from "./playlistSort"

export interface Order {
  field: PlaylistSortField
  order: SortOrder
}

const AS_GIVEN: Order = { field: "position", order: "asc" }

/** What a press on a heading makes of the order: up, down, and back to how the page came. */
export function pressed(was: Order, field: PlaylistSortField, first: Order): Order {
  if (field !== was.field) return { field, order: "asc" }
  if (was.order === "asc") return { field, order: "desc" }
  return first.field === field ? { field, order: "asc" } : first
}

/** The order of a page that holds all its songs. It belongs to `page` alone: another one starts as it came. */
export function useSorted<T extends Sortable>(given: T[], page: string | number = "", first: Order = AS_GIVEN) {
  const [chosen, setChosen] = useState<{ page: string | number; by: Order } | null>(null)
  const by = chosen?.page === page ? chosen.by : first
  const { field, order } = by
  // the songs came in the first order already
  const asCame = field === first.field && order === first.order
  const sort = useCallback(<S extends Sortable>(list: S[]) => (asCame ? list : sortPlaylistSongs(list, field, order)), [asCame, field, order])
  const songs = useMemo(() => sort(given), [given, sort])
  const onSortChange = useCallback(
    (to: string, how?: SortOrder) =>
      setChosen((was) => {
        const now = was?.page === page ? was.by : first
        const next = to as PlaylistSortField
        return { page, by: how ? { field: next, order: how } : pressed(now, next, first) }
      }),
    [page, first],
  )
  return { songs, sort, sorting: { sortField: field, sortOrder: order, onSortChange } }
}
