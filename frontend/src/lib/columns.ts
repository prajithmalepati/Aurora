/* The columns of a song list. What each looks like: components/songs/columns.tsx. */

/** In their usual order. `fixed`: neither hidden nor moved. `optional`: hidden until turned on. */
const COLUMNS = [
  { id: "index", minWidth: 40, fixed: true },
  { id: "title", minWidth: 240, fixed: true },
  { id: "type", minWidth: 48 },
  { id: "duration", minWidth: 96 },
  { id: "artist", minWidth: 100 },
  { id: "album", minWidth: 100 },
  { id: "year", minWidth: 56, optional: true },
  { id: "genre", minWidth: 80, optional: true },
  { id: "plays", minWidth: 52, optional: true },
  { id: "last_played", minWidth: 88, optional: true },
  { id: "tags", minWidth: 100 },
] as const satisfies readonly { id: string; minWidth: number; fixed?: true; optional?: true }[]

export type ColumnId = (typeof COLUMNS)[number]["id"]

const idsOf = (wanted: (column: (typeof COLUMNS)[number]) => boolean): ColumnId[] => COLUMNS.filter(wanted).map((c) => c.id)

export const DEFAULT_ORDER: readonly ColumnId[] = idsOf(() => true)
export const FIXED_COLUMN_IDS: readonly ColumnId[] = idsOf((c) => "fixed" in c)
export const TOGGLEABLE_COLUMN_IDS: readonly ColumnId[] = idsOf((c) => !("fixed" in c))
export const OPTIONAL_COLUMN_IDS: readonly ColumnId[] = idsOf((c) => "optional" in c)

const WIDTHS = new Map<string, number>(COLUMNS.map((c) => [c.id, c.minWidth]))

/** What was kept may name a column that is gone. */
export const isColumnId = (id: string): id is ColumnId => WIDTHS.has(id)

export const minWidthOf = (id: ColumnId): number => WIDTHS.get(id)!
