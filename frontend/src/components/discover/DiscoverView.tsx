/* Discover: songs that play right away without a file of one's own. Nothing goes into the library until it is asked to. */
import { Check, Plus } from "lucide-react"
import { ViewHeader } from "@/components/layout/ViewHeader"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { songsTarget } from "@/components/menu/targets"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { Equalizer } from "@/components/ui/Equalizer"
import { Nothing } from "@/components/ui/Nothing"
import { Skeleton } from "@/components/ui/skeleton"
import { displayArtist } from "@/lib/displayArtist"
import { isGuest } from "@/lib/guestSongs"
import { onPressKeys } from "@/lib/pressKeys"
import { useSlow } from "@/lib/useSlow"
import { formatDuration } from "@/lib/utils"
import { newLoad } from "@/mix/play"
import { useAddonStore } from "@/stores/addonStore"
import { useDiscoverPage, useDiscoverSource, useDiscoverStore, wordsOf } from "@/stores/discoverStore"
import { shuffleArray, usePlayerStore } from "@/stores/playerStore"
import { openSettings } from "@/stores/settingsPageStore"
import type { Song } from "@/types"

/** On a phone the genres are one line that is swiped: it opens where the chosen one is. */
function startAtChosen(line: HTMLElement | null) {
  const chosen = line?.querySelector<HTMLElement>('[aria-pressed="true"]')
  if (line && chosen) line.scrollLeft = chosen.offsetLeft - (line.clientWidth - chosen.offsetWidth) / 2
}

export function DiscoverView() {
  const source = useDiscoverSource()
  const { genre, query, songs, status, choose, setQuery, load } = useDiscoverPage()
  const words = wordsOf(query)
  const sourceId = source?.id

  const reading = useAddonStore((s) => s.reading)
  // the list of sources itself could not be read
  const unread = source === undefined && !reading
  const waits = source !== null && !unread && status === "loading"
  const slow = useSlow(waits, 400)
  const play = (list: Song[], at?: number) => newLoad().play(list[at ?? 0], list, null, undefined, at)
  const some = songs.length > 0
  const name = source?.name ?? "Audius"

  return (
    <div className="pb-4">
      <ViewHeader
        title="Discover"
        count={source ? `From ${name}` : "\u00a0"}
        onPlay={some ? () => play(songs) : undefined}
        onShuffle={some ? () => play(shuffleArray(songs)) : undefined}
        search={source ? { value: query, onChange: setQuery, placeholder: `Search ${name}...` } : undefined}
        shelf={{ songs, onPlay: (_, at) => play(songs, at) }}
        pending={waits}
        roomy
      />
      <div className="px-4 md:px-6">
        {source && (
          <div ref={startAtChosen} className="genres mb-4 flex flex-wrap items-center gap-2 px-2" role="group" aria-label="Genre">
            {[null, ...(source.genres ?? [])].map((g) => (
              <button key={g ?? ""} type="button" className="chip" aria-pressed={!words && genre === g} onClick={() => choose(g)}>
                {g ?? "Popular now"}
              </button>
            ))}
          </div>
        )}
        {source === null ? (
          <Nothing place={{ kind: "discover-off" }} onAction={() => openSettings("connections")} />
        ) : unread ? (
          <Nothing place={{ kind: "unreadable", what: "sources" }} onAction={() => void useAddonStore.getState().fetchAddons()} />
        ) : status === "unreachable" ? (
          <Nothing place={{ kind: "offline", name }} onAction={() => sourceId && void load(sourceId, { again: true })} />
        ) : status === "here" && !some ? (
          words ? <Nothing place={{ kind: "search", query }} onAction={() => setQuery("")} /> : <Nothing place={{ kind: "genre" }} onAction={() => choose(null)} />
        ) : (
          <div data-waiting={waits || undefined}>
            {songs.map((song, at) => (
              <DiscoverRow key={song.id} song={song} at={at} onPlay={() => play(songs, at)} />
            ))}
            {slow && <GraySongs />}
          </div>
        )}
        {source?.links && (
          <p className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-1 px-2 text-[13px] text-[var(--text-3)]">
            {`Music from ${name}, shared by its makers`}
            {source.links.map(({ name: to, url }) => (
              <a key={url} href={url} target="_blank" rel="noopener noreferrer" className="text-[var(--text-2)] hover:underline">
                {to}
              </a>
            ))}
          </p>
        )}
      </div>
    </div>
  )
}

/** Songs that are still on their way, as high as the real ones. */
function GraySongs() {
  return (
    <div aria-hidden="true">
      {Array.from({ length: 12 }, (_, i) => (
        <div key={i} data-gray className="shelf-line flex h-[52px] items-center gap-3 px-2">
          <Skeleton className="h-10 w-10 flex-none rounded-sm" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3 w-48 max-w-full" />
            <Skeleton className="h-3 w-32 max-w-full" />
          </div>
          <Skeleton className="h-3 w-10 flex-none" />
        </div>
      ))}
    </div>
  )
}

/** Looks as a row of the history does, with what puts the song into the library. */
function DiscoverRow({ song, at, onPlay }: { song: Song; at: number; onPlay: () => void }) {
  const playing = usePlayerStore((s) => s.isPlaying && s.currentSong?.id === song.id)
  const adding = useDiscoverStore((s) => s.adding.has(song.id))
  const add = useDiscoverStore((s) => s.addToLibrary)
  const here = !isGuest(song)
  const target = () => songsTarget([song], { play: onPlay })
  const menu = menuProps(target)
  return (
    <div
      role="button"
      tabIndex={0}
      data-at={at}
      aria-label={`Play ${song.title} by ${displayArtist(song)}`}
      className="shelf-line group has-more flex h-[52px] items-center gap-3 px-2 rounded-[10px] transition-colors cursor-pointer select-none hover:bg-[var(--fill-soft)]"
      onClick={onPlay}
      {...menu}
      onKeyDown={(e) => {
        menu.onKeyDown(e)
        onPressKeys(e, onPlay)
      }}
    >
      <AlbumArt song={song} size="sm" className="flex-shrink-0 rounded-sm" />
      <div className="flex-1 min-w-0">
        <p className="text-[13px] text-[var(--text)] truncate leading-tight">{song.title}</p>
        <p className="text-[13px] text-[var(--text-2)] truncate">{displayArtist(song)}</p>
      </div>
      {playing && <Equalizer playing />}
      <span className="hidden sm:block text-[13px] text-[var(--text-3)] tabular-nums flex-shrink-0 min-w-10 text-right">
        {formatDuration(song.duration)}
      </span>
      <button
        type="button"
        className="btn-quiet btn-icon"
        disabled={here || adding}
        aria-label={here ? `${song.title} is in your library` : `Add ${song.title} to library`}
        title={here ? "In your library" : "Add to library"}
        onClick={(e) => {
          e.stopPropagation()
          void add(song)
        }}
      >
        {here ? <Check className="h-4 w-4" strokeWidth={1.75} /> : <Plus className="h-4 w-4" strokeWidth={1.75} />}
      </button>
      <MoreButton target={target} label={`More for ${song.title}`} />
    </div>
  )
}
