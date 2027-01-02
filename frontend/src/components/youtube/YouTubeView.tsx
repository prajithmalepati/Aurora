/* A search on YouTube, for listeners who have yt-dlp and have switched it on. What it finds plays right away; nothing goes into the library until it is
   asked to. */
import { useState } from "react"
import { Check, Plus } from "lucide-react"
import { ViewHeader } from "@/components/layout/ViewHeader"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { songsTarget } from "@/components/menu/targets"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { NewToYou } from "@/components/youtube/NewToYou"
import { Equalizer } from "@/components/ui/Equalizer"
import { Nothing } from "@/components/ui/Nothing"
import { Skeleton } from "@/components/ui/skeleton"
import { displayArtist } from "@/lib/displayArtist"
import { isGuest } from "@/lib/guestSongs"
import { onPressKeys } from "@/lib/pressKeys"
import { playFound } from "@/lib/similar"
import { useSlow } from "@/lib/useSlow"
import { formatDuration } from "@/lib/utils"
import { newLoad } from "@/mix/play"
import { playAs, useYouTubePage, useYouTubeSource, useYouTubeStore } from "@/stores/youtubeStore"
import { shuffleArray, usePlayerStore } from "@/stores/playerStore"
import { useSongStore, type View } from "@/stores/songStore"
import { useLearnt } from "@/stores/soughtStore"
import { openSettings } from "@/stores/settingsPageStore"
import type { Song } from "@/types"

export function YouTubeView() {
  const source = useYouTubeSource()
  const { query, songs: found, status, fault, setQuery, load } = useYouTubePage()
  const songs = useLearnt(found)
  const waits = source !== null && status === "loading"
  const slow = useSlow(waits, 400)
  const playAll = (list: Song[]) => newLoad().play(list[0], list, null, undefined, 0)
  const play = (song: Song) => void playFound(song, songs)
  const some = songs.length > 0
  const chooseFor = useSongStore((s) => (s.view.kind === "youtube" ? s.view.chooseFor : undefined))
  const name = "YouTube"

  return (
    <div className="pb-4">
      <ViewHeader
        title={name}
        count={some ? `${songs.length} ${songs.length === 1 ? "song" : "songs"}` : "\u00a0"}
        onPlay={some ? () => playAll(songs) : undefined}
        onShuffle={some ? () => playAll(shuffleArray(songs)) : undefined}
        search={source ? { value: query, onChange: setQuery, placeholder: `Search ${name}...` } : undefined}
        shelf={{ songs, onPlay: play }}
        pending={waits}
        roomy
      />
      <div className="px-4 md:px-6">
        {chooseFor && source && (
          <div className="flex min-h-[52px] items-center gap-3 px-2 text-[13px] text-[var(--text-2)]">
            <p className="min-w-0 flex-1 truncate">
              Which one is “{chooseFor.song.title}” by {displayArtist(chooseFor.song)}? Press a song to hear it.
            </p>
            <button type="button" className="btn-quiet btn-sm flex-none" onClick={() => useSongStore.getState().setView(chooseFor.from)}>Cancel</button>
          </div>
        )}
        {source === null ? (
          <Nothing place={{ kind: "source-off", name }} onAction={() => openSettings("connections")} />
        ) : status === "idle" ? (
          chooseFor ? <Nothing place={{ kind: "to-search", name }} /> : (
            <NewToYou source={source.id} row={(song, at, others) => <FoundRow key={song.id} song={song} at={at} onPlay={() => void playFound(song, others)} />} />
          )
        ) : status === "unreachable" ? (
          <Nothing place={fault ? { kind: "yt-dlp", ...fault } : { kind: "offline", name }} onAction={() => void load(source.id, { again: true })} />
        ) : status === "here" && !some ? (
          <Nothing place={{ kind: "search", query }} onAction={() => setQuery("")} />
        ) : (
          <div data-waiting={waits || undefined}>
            {songs.map((song, at) => (
              <FoundRow key={song.id} song={song} at={at} onPlay={() => play(song)} onUse={chooseFor && song.external_id && song.external_id !== chooseFor.song.external_id ? () => void use(song, chooseFor) : undefined} plays={!!chooseFor?.song.external_id && song.external_id === chooseFor.song.external_id} />
            ))}
            {slow && <GraySongs />}
          </div>
        )}
      </div>
    </div>
  )
}

async function use(chosen: Song, { song, from }: { song: Song; from: View }) {
  if (await playAs(song, chosen)) useSongStore.getState().setView(from)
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
function FoundRow({ song, at, onPlay, onUse, plays = false }: {
  song: Song
  at: number
  onPlay: () => void
  /** it is chosen for a song of the library */
  onUse?: () => void
  /** it is the one that plays for that song now */
  plays?: boolean
}) {
  const playing = usePlayerStore((s) => s.isPlaying && s.currentSong?.id === song.id)
  const adding = useYouTubeStore((s) => s.adding.has(song.id))
  const add = useYouTubeStore((s) => s.addToLibrary)
  const [added, setAdded] = useState(false)
  const here = added || !isGuest(song)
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
      {plays && <span className="flex-none text-[13px] text-[var(--text-2)]">Plays now</span>}
      {onUse && (
        <button type="button" className="btn-sec btn-sm flex-none" aria-label={`Use this one: ${song.title}`} onClick={(e) => { e.stopPropagation(); onUse() }}>
          Use this one
        </button>
      )}
      <button
        type="button"
        className="btn-quiet btn-icon"
        disabled={here || adding}
        aria-label={here ? `${song.title} is in your library` : `Add ${song.title} to library`}
        title={here ? "In your library" : "Add to library"}
        onClick={(e) => {
          e.stopPropagation()
          void add(song).then((mine) => setAdded(!!mine))
        }}
      >
        {here ? <Check className="h-4 w-4" strokeWidth={1.75} /> : <Plus className="h-4 w-4" strokeWidth={1.75} />}
      </button>
      <MoreButton target={target} label={`More for ${song.title}`} />
    </div>
  )
}
