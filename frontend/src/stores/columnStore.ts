import { create } from "zustand"
import { DEFAULT_ORDER, OPTIONAL_COLUMN_IDS, isColumnId, minWidthOf, type ColumnId } from "@/lib/columns"
import { store, stored } from "@/lib/storage"

// ── Page contexts where columns are independently configured ──
export type ColumnContext = "all-songs" | "playlist" | "album" | "folder" | "tags" | "history"

interface ColumnConfig {
  order: ColumnId[]
  hidden: ColumnId[]
  widths: Partial<Record<ColumnId, number>>
}

interface ColumnState {
  // Per-context configs (in-memory, loaded from localStorage)
  configs: Record<ColumnContext, ColumnConfig>
  // Getters
  getConfig: (ctx: ColumnContext) => ColumnConfig
  // Mutations
  setOrder: (ctx: ColumnContext, order: ColumnId[]) => void
  toggleVisible: (ctx: ColumnContext, id: ColumnId) => void
  setWidths: (ctx: ColumnContext, widths: Partial<Record<ColumnId, number>>) => void
  reset: (ctx: ColumnContext) => void
}

/** Hidden at first: what the page already says, and the optional ones. */
const HIDDEN: Record<ColumnContext, ColumnId[]> = {
  "all-songs": ["artist"],
  playlist: ["type", "artist", "album"],
  album: ["type", "artist", "album"],
  folder: ["artist"],
  tags: ["artist"],
  // the artist stands under the title, and when it was played at the end of the line
  history: ["type", "artist", "album", "tags"],
}

const usual = (ctx: ColumnContext): ColumnConfig => ({
  order: [...DEFAULT_ORDER],
  hidden: [...HIDDEN[ctx], ...OPTIONAL_COLUMN_IDS],
  widths: {},
})

const STORAGE_PREFIX = "aurora-cols-"

/** What was kept, without columns that are gone and with those that are new since: optional ones hidden. */
function brought(kept: ColumnConfig): ColumnConfig {
  const order = kept.order.filter(isColumnId)
  const added = DEFAULT_ORDER.filter((id) => !order.includes(id))
  const hidden = kept.hidden.filter(isColumnId)
  const widths: ColumnConfig["widths"] = {}
  for (const [id, width] of Object.entries(kept.widths)) {
    if (isColumnId(id)) widths[id] = Math.max(width, minWidthOf(id))
  }
  return {
    order: [...order, ...added],
    hidden: [...hidden, ...added.filter((id) => OPTIONAL_COLUMN_IDS.includes(id) && !hidden.includes(id))],
    widths,
  }
}

function loadConfig(ctx: ColumnContext): ColumnConfig {
  const kept = stored(STORAGE_PREFIX + ctx)
  if (!kept) return usual(ctx)
  try {
    return brought(JSON.parse(kept) as ColumnConfig)
  } catch {
    return usual(ctx)
  }
}

const saveConfig = (ctx: ColumnContext, config: ColumnConfig) => store(STORAGE_PREFIX + ctx, JSON.stringify(config))

// ── Initialize all contexts ──
function loadAllConfigs(): Record<ColumnContext, ColumnConfig> {
  return {
    "all-songs": loadConfig("all-songs"),
    playlist: loadConfig("playlist"),
    album: loadConfig("album"),
    folder: loadConfig("folder"),
    tags: loadConfig("tags"),
    history: loadConfig("history"),
  }
}

export const useColumnStore = create<ColumnState>((set, get) => ({
  configs: loadAllConfigs(),

  getConfig: (ctx) => get().configs[ctx],

  setOrder: (ctx, order) => {
    set((state) => {
      const config = { ...state.configs[ctx], order }
      saveConfig(ctx, config)
      return { configs: { ...state.configs, [ctx]: config } }
    })
  },

  toggleVisible: (ctx, id) => {
    set((state) => {
      const current = state.configs[ctx]
      const hidden = current.hidden.includes(id)
        ? current.hidden.filter((h) => h !== id)
        : [...current.hidden, id]
      const config = { ...current, hidden }
      saveConfig(ctx, config)
      return { configs: { ...state.configs, [ctx]: config } }
    })
  },

  setWidths: (ctx, changed) => {
    set((state) => {
      const current = state.configs[ctx]
      const widths = { ...current.widths, ...changed }
      const config = { ...current, widths }
      saveConfig(ctx, config)
      return { configs: { ...state.configs, [ctx]: config } }
    })
  },

  reset: (ctx) => {
    const config = usual(ctx)
    saveConfig(ctx, config)
    set((state) => ({
      configs: { ...state.configs, [ctx]: config },
    }))
  },
}))
