/* The Mix screen: a wall of covers under a header that says in words what it will play. */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { ScanDialog } from "@/components/scanner/ScanDialog"
import { SaveSmartPlaylistDialog } from "@/components/smart-playlists/SaveSmartPlaylistDialog"
import { playMix } from "@/mix/play"
import { emptyState, runMix, shuffled, type MixState } from "@/mix/model"
import type { GroupId } from "@/mix/index"
import { toQuery, type Query } from "@/mix/query"
import { libraryVersion, onLibraryChange } from "@/mix/stale"
import { useMix } from "@/mix/store"
import { useStage } from "@/night/stage"
import { useFilterStore } from "@/stores/filterStore"
import { usePlayerStore } from "@/stores/playerStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { useSongStore } from "@/stores/songStore"
import { FilterMenu } from "./FilterMenu"
import { MixHeader } from "./MixHeader"
import { Wall } from "./Wall"
import "./mix.css"

const change = (next: (state: MixState) => MixState) => useMix.getState().change(next)
const clearAll = () => change((s) => ({ ...emptyState(), arrange: s.arrange }))

/** True once `busy` has lasted longer than a moment: a quick answer should not flash a skeleton. */
function useSlow(busy: boolean): boolean {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!busy) return
    const timer = setTimeout(() => setSlow(true), 150)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [busy])
  return busy && slow
}

/** Open today's typed query, filled with what is picked. */
function writeQuery(query: string) {
  useSmartPlaylistStore.getState().cancelEditing()
  const filter = useFilterStore.getState()
  filter.clearResults()
  filter.setIsQuickTagView(false)
  filter.setQuery(query)
  filter.setTyping(true)
}

function Nothing({ title, hint, action, onAction }: { title: string; hint: string; action: string; onAction: () => void }) {
  return (
    <div className="mix-nothing">
      <h2>{title}</h2>
      <p>{hint}</p>
      <button className="btn-sec" onClick={onAction}>
        {action}
      </button>
    </div>
  )
}

export function MixView() {
  const index = useMix((s) => s.index)
  const state = useMix((s) => s.state)
  const loading = useMix((s) => s.loading)
  const failed = useMix((s) => s.failed)
  const flat = useStage((s) => s.flat)
  const version = useSyncExternalStore(onLibraryChange, libraryVersion)
  useEffect(() => void useMix.getState().load(), [version])

  const result = useMemo(() => (index ? runMix(index, state) : null), [index, state])
  const [menu, setMenu] = useState<{ group: GroupId; anchor: HTMLElement } | null>(null)
  const [saving, setSaving] = useState<Query | null>(null)
  const [scanning, setScanning] = useState(false)
  const slow = useSlow(!index && loading)
  const [headHeight, setHeadHeight] = useState(0)

  const songIds = useCallback(
    (rows: Int32Array) => Array.from(rows, (row) => index!.columns.id[row]),
    [index],
  )

  const play = () => void playMix(songIds(result!.wall.songs))
  const shuffle = () => {
    const ids = songIds(shuffled(index!, result!.wall.songs, 1 + (Date.now() % 9973)))
    // shuffling should be heard: not the song that is already on
    if (ids.length > 1 && ids[0] === usePlayerStore.getState().currentSong?.id) ids.push(ids.shift()!)
    void playMix(ids)
  }
  const save = () => {
    // a half-done edit would make this dialog overwrite that smart playlist
    useSmartPlaylistStore.getState().cancelEditing()
    setSaving(toQuery(state, index!))
  }

  const closeMenu = useCallback(
    (back: boolean) => {
      if (back) menu?.anchor.focus({ preventScroll: true })
      setMenu(null)
    },
    [menu],
  )
  const openMenu = (group: GroupId, anchor: HTMLElement) =>
    setMenu((open) => (open?.group === group ? null : { group, anchor }))

  return (
    <div className="mix" data-flat={flat || undefined}>
      <Wall
        index={index}
        wall={result?.wall ?? null}
        menuOpen={menu !== null}
        onHead={setHeadHeight}
        onPlay={(from) => void playMix(songIds(result!.wall.songs), from)}
        header={
          <MixHeader
            index={index}
            state={state}
            result={result}
            open={menu?.group ?? null}
            onChange={change}
            onClear={clearAll}
            onMenu={openMenu}
            onPlay={play}
            onShuffle={shuffle}
            onSave={save}
            onWrite={() => writeQuery(index ? toQuery(state, index).query : "")}
          />
        }
      />

      {menu && index && result && (
        <FilterMenu
          key={menu.group}
          group={menu.group}
          anchor={menu.anchor}
          index={index}
          state={state}
          counts={result.counts[menu.group]}
          onChange={change}
          onClose={closeMenu}
        />
      )}

      {slow && (
        <div className="mix-skeleton" aria-hidden="true" style={{ top: headHeight }}>
          {Array.from({ length: 40 }, (_, i) => (
            <i key={i} />
          ))}
        </div>
      )}
      {!index && failed && (
        <Nothing
          title="Your library could not be read."
          hint="Check that Aurora is still running."
          action="Try again"
          onAction={() => {
            useMix.setState({ version: -1 })
            void useMix.getState().load()
          }}
        />
      )}
      {index && index.size === 0 && (
        <Nothing
          title="No music yet."
          hint="Add a folder and it appears here."
          action="Add a folder"
          onAction={() => setScanning(true)}
        />
      )}
      {index && index.size > 0 && result?.count === 0 && (
        <Nothing
          title="No songs match."
          hint="Remove a filter, or start again."
          action="Show everything"
          onAction={clearAll}
        />
      )}

      <SaveSmartPlaylistDialog
        open={saving !== null}
        onOpenChange={(open) => !open && setSaving(null)}
        query={saving?.query ?? ""}
        notes={saving?.inexact}
      />
      <ScanDialog
        open={scanning}
        onOpenChange={setScanning}
        onScanComplete={() => void useSongStore.getState().refetchSongs()}
      />
    </div>
  )
}
