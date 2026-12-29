import { ViewHeader } from "@/components/layout/ViewHeader"
import { useRef, useEffect, useState, useMemo } from "react"
import { useFilterStore } from "@/stores/filterStore"
import { useTagStore } from "@/stores/tagStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { usePlayerStore } from "@/stores/playerStore"
import { QueryInput, validateQuery } from "./QueryInput"
import { AutocompleteDropdown, type SuggestionItem } from "./AutocompleteDropdown"
import { SongTable } from "@/components/songs/SongTable"
import { X, SlidersHorizontal, Bookmark, ChevronLeft } from "lucide-react"
import { exampleQueries } from "@/lib/exampleQueries"
import { useSorted } from "@/lib/useSorted"
import type { Song } from "@/types"
import { parseChipStates, isAtomRepresentable } from "@/lib/chipState"
import { chipClassName } from "./chipClass"
import { FieldChipRow } from "./FieldChipRow"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { useSongStore } from "@/stores/songStore"
import { showCovers } from "@/mix/showCovers"
import { Nothing } from "@/components/ui/Nothing"
import { SaveSmartPlaylistDialog } from "@/components/smart-playlists/SaveSmartPlaylistDialog"

const OPERATORS = ["AND", "OR", "NOT", "(", ")"] as const

function BackToCovers() {
  return (
    <button onClick={showCovers} aria-label="Back to covers" title="Back to covers" className="shelf-back">
      <ChevronLeft className="h-5 w-5" strokeWidth={2} aria-hidden="true" />
    </button>
  )
}

export function QueryBuilder() {
  const query = useFilterStore((state) => state.query)
  const found = useFilterStore((state) => state.results)
  const { songs: results, sort, sorting } = useSorted(found)
  const resultsVersion = useFilterStore((state) => state.resultsVersion)
  const error = useFilterStore((state) => state.error)
  const loading = useFilterStore((state) => state.loading)
  const isQuickTagView = useFilterStore((state) => state.isQuickTagView)
  const quickTagEditorOpen = useFilterStore((state) => state.quickTagEditorOpen)
  const appendToQuery = useFilterStore((state) => state.appendToQuery)
  const toggleAtom = useFilterStore((state) => state.toggleAtom)
  const executeFilter = useFilterStore((state) => state.executeFilter)
  const jam = useFilterStore((state) => state.jamFilter)
  const jamFilter = () => void jam(sort)
  const shuffleAndJamFilter = useFilterStore((state) => state.shuffleAndJamFilter)
  const clearResults = useFilterStore((state) => state.clearResults)
  const setQuickTagEditorOpen = useFilterStore((state) => state.setQuickTagEditorOpen)

  const playSong = usePlayerStore((state) => state.playSong)
  const tags = useTagStore((state) => state.tags)
  const playlists = usePlaylistStore((state) => state.playlists)

  // Smart playlist editing state
  const editingSmartPlaylist = useSmartPlaylistStore((s) => s.editingSmartPlaylist)
  const cancelEditing = useSmartPlaylistStore((s) => s.cancelEditing)
  const [saveDialogOpen, setSaveDialogOpen] = useState(false)

  // Derive chip states from query + known atoms
  const knownAtomNames = useMemo(
    () => [...tags.map((t) => t.name), ...playlists.map((p) => p.name)],
    [tags, playlists]
  )
  const { states: chipStates, isCustom } = useMemo(
    () => parseChipStates(query, knownAtomNames),
    [query, knownAtomNames]
  )

  const [searchFired, setSearchFired] = useState(false)

  // Debounce auto-search on query change
  useEffect(() => {
    if (!query.trim()) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the fired flag when the query is cleared
      setSearchFired(false)
      return
    }
    if (!validateQuery(query)) return
    const timer = setTimeout(() => {
      setSearchFired(true)
      void executeFilter()
    }, 280)
    return () => clearTimeout(timer)
  }, [query]) // eslint-disable-line react-hooks/exhaustive-deps -- a search starts when the query changes, not when the function is a new one

  // Autocomplete state lifted from QueryInput so it can render in-flow
  const [dropdownItems, setDropdownItems] = useState<SuggestionItem[]>([])
  const [dropdownShow, setDropdownShow] = useState(false)
  const [dropdownIdx, setDropdownIdx] = useState(-1)
  const dropdownAcceptRef = useRef<(item: SuggestionItem) => void>(() => {})

  function handleDropdownChange(
    items: SuggestionItem[],
    show: boolean,
    accept: (item: SuggestionItem) => void,
    idx: number
  ) {
    dropdownAcceptRef.current = accept
    setDropdownItems(items)
    setDropdownShow(show)
    setDropdownIdx(idx)
  }

  const handlePlaySong = (song: Song) => {
    playSong(song, results)
  }

  const hasSearched = searchFired || loading

  // Strip surrounding quotes to get a clean display name for the compact header.
  const displayTagName = query.replace(/^"|"$/g, "").trim()

  /* ── COMPACT HEADER (quick-tag mode, editor hidden) ─────────────────────── */
  if (isQuickTagView && !quickTagEditorOpen) {
    return (
      <div className="pb-4">
        <ViewHeader
          above={<BackToCovers />}
          title={displayTagName}
          count={loading ? "…" : `${results.length} ${results.length === 1 ? "song" : "songs"}`}
          onPlay={results.length > 0 ? jamFilter : undefined}
          onShuffle={results.length > 0 ? shuffleAndJamFilter : undefined}
          disabled={loading}
          pending={loading}
          actions={
            <button onClick={() => setQuickTagEditorOpen(true)} title="Edit query" className="btn-sec btn-sm">
              <SlidersHorizontal className="h-4 w-4" strokeWidth={2} />
              <span className="head-word">Edit query</span>
            </button>
          }
        />

        {/* Results */}
        <div className="px-4">
          {loading ? (
            <SongTable songs={[]} loading={true} showSort={false} columnContext="tags" />
          ) : error ? (
            <div className="py-16 text-center">
              <p className="text-[18px] text-[var(--danger)]">{error}</p>
            </div>
          ) : results.length === 0 ? (
            <MixEmptyState />
          ) : (
            <SongTable songs={results} loading={false} onPlay={handlePlaySong} animKey={resultsVersion} {...sorting} showSort={false} disableInfiniteScroll columnContext="tags" />
          )}
        </div>
      </div>
    )
  }

  /* ── FULL QUERY BUILDER (manual mode or after "Edit query") ─────────────── */
  const typed = query.trim() !== ""
  const here = typed && !error ? results : []
  return (
    <div className="pb-4">
      <ViewHeader
        above={<BackToCovers />}
        title="Mix"
        count={hasSearched && !error && !loading ? `${results.length} ${results.length === 1 ? "song" : "songs"}` : undefined}
        shelf={{ songs: here, onPlay: handlePlaySong }}
        onPlay={here.length ? jamFilter : undefined}
        onShuffle={here.length ? shuffleAndJamFilter : undefined}
        shuffleLabel="Shuffle and play"
        actions={
          <>
            {(editingSmartPlaylist || here.length > 0) && (
              <button onClick={() => setSaveDialogOpen(true)} disabled={loading || !typed} title={editingSmartPlaylist ? "Save changes" : "Save mix"} className="btn-sec btn-sm">
                <Bookmark className="h-4 w-4" strokeWidth={2} />
                <span className="head-word">{editingSmartPlaylist ? "Save changes" : "Save mix"}</span>
              </button>
            )}
            {typed && (
              <button onClick={clearResults} title="Clear" className="btn-quiet btn-sm">
                <X className="h-4 w-4" />
                <span className="head-word">Clear</span>
              </button>
            )}
          </>
        }
      />

      <div className="shelf-line px-4 md:px-8">
        {/* the field first; what helps to write in it stands quietly below */}
        <div className={`field-box mix-query-bar ${error ? "mix-query-bar--error" : ""}`}>
          <QueryInput onDropdownChange={handleDropdownChange} />
        </div>

        {/* In-flow autocomplete — slides what is below down when suggestions are present */}
        <div
          style={{
            maxHeight: dropdownShow && dropdownItems.length > 0
              ? `${dropdownItems.length * 34 + 8}px`
              : "0px",
            overflow: "hidden",
            transition: "max-height 180ms cubic-bezier(0.25, 0.46, 0.45, 0.94)",
          }}
        >
          <AutocompleteDropdown
            suggestions={dropdownItems}
            selectedIndex={dropdownIdx}
            onSelect={(item) => dropdownAcceptRef.current(item)}
          />
        </div>

        {error && <p className="px-4 pt-1.5 text-[13px] text-[var(--danger)]">{error}</p>}

        <div className="flex flex-wrap items-center gap-1.5 py-2">
          {/* Field chips (played, genre, year…) and the + Filter picker */}
          <FieldChipRow query={query} knownAtoms={knownAtomNames} />
          <span className="w-2 flex-shrink-0" />
          {tags.map((tag) => {
            const representable = isAtomRepresentable(tag.name)
            return (
              <button
                key={tag.id}
                onClick={(e) => toggleAtom(tag.name, e.shiftKey)}
                disabled={!representable}
                title={
                  representable
                    ? "Click: include · again: exclude · again: clear"
                    : `Cannot use in filter: tag name contains both " and ' characters`
                }
                className={`chip ${representable ? chipClassName(chipStates.get(tag.name) ?? "neutral") : "opacity-40 !cursor-not-allowed"}`}
              >
                {tag.name}
              </button>
            )
          })}
          {tags.length > 0 && <span className="w-2 flex-shrink-0" />}
          {OPERATORS.map((op) => (
            <button key={op} onClick={() => appendToQuery(op)} className="mix-kbd">
              {op}
            </button>
          ))}
          {playlists.length > 0 && <span className="w-2 flex-shrink-0" />}
          {playlists.map((playlist) => {
            const representable = isAtomRepresentable(playlist.name)
            return (
              <button
                key={playlist.id}
                onClick={(e) => toggleAtom(playlist.name, e.shiftKey)}
                disabled={!representable}
                title={
                  representable
                    ? "Click: include · again: exclude · again: clear"
                    : `Cannot use in filter: name contains both " and ' characters`
                }
                className={`chip ${representable ? chipClassName(chipStates.get(playlist.name) ?? "neutral") : "opacity-40 !cursor-not-allowed"}`}
              >
                <span
                  className="w-[5px] h-[5px] rounded-full flex-shrink-0"
                  style={{ backgroundColor: "#a78bfa" }}
                />
                {playlist.name}
              </button>
            )
          })}
          {isCustom && <span className="ml-2 text-[13px] font-medium text-[var(--text-3)] flex-shrink-0">custom query</span>}
        </div>

        {editingSmartPlaylist && (
          <div className="mt-3 flex items-center gap-2 text-[13px] text-[var(--text-2)]">
            <span className="truncate">Editing <strong className="text-[var(--text)]">{editingSmartPlaylist.name}</strong></span>
            <button onClick={cancelEditing} className="btn-quiet btn-icon !h-7 !w-7" aria-label="Cancel editing">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      <div className="mt-3 px-4">
        {!typed ? (
          <Examples />
        ) : error || !hasSearched ? null : results.length > 0 ? (
          // the last answer stays while the next is on its way
          <SongTable songs={results} loading={false} onPlay={handlePlaySong} animKey={resultsVersion} {...sorting} showSort={false} disableInfiniteScroll columnContext="tags" />
        ) : loading ? (
          <SongTable songs={[]} loading={true} showSort={false} columnContext="tags" />
        ) : (
          <MixEmptyState />
        )}
      </div>

      {/* Save Smart Playlist Dialog */}
      <SaveSmartPlaylistDialog
        open={saveDialogOpen}
        onOpenChange={setSaveDialogOpen}
        query={query}
        onCreated={(def) => {
          useSongStore.getState().setView({ kind: "smart-playlist", playlistId: def.id })
        }}
      />
    </div>
  )
}

function MixEmptyState() {
  const setQuery = useFilterStore((s) => s.setQuery)
  const executeFilter = useFilterStore((s) => s.executeFilter)
  return <Nothing place={{ kind: "query" }} onAction={() => { setQuery(""); void executeFilter() }} />
}

/** While the field is empty: queries to press. */
function Examples() {
  const tags = useTagStore((s) => s.tags)
  const songs = useSongStore((s) => s.songs)
  const setQuery = useFilterStore((s) => s.setQuery)
  const examples = useMemo(() => exampleQueries(tags.map((t) => t.name), songs), [tags, songs])
  if (!examples.length) return null
  return (
    <div className="px-4">
      <h2 className="mb-2 text-[13px] font-medium text-[var(--text-2)]">Try one of these</h2>
      <div className="flex flex-wrap gap-2">
        {examples.map((example) => (
          <button key={example} type="button" onClick={() => setQuery(example)} className="chip font-mono">
            {example}
          </button>
        ))}
      </div>
    </div>
  )
}
