/* A year, a month or all time in what was heard: how long, when, and what most. */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { CalendarDays, ChevronLeft, ImageDown } from "lucide-react"
import { ViewHeader } from "@/components/layout/ViewHeader"
import { run } from "@/components/menu/actions"
import { menuProps } from "@/components/menu/menuProps"
import { albumTarget, artistTarget, songsTarget } from "@/components/menu/targets"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { Dropdown } from "@/components/ui/Dropdown"
import { Nothing } from "@/components/ui/Nothing"
import { onAndroid } from "@/lib/android"
import { displayArtist } from "@/lib/displayArtist"
import { artistsHeard, count, firstPeriod, hourLine, howLong, lookBack, periodKeys, periodOf, timeLine, type Bar, type LookingBack as Back } from "@/lib/lookingBack"
import type { Target } from "@/lib/menuTarget"
import { onPressKeys } from "@/lib/pressKeys"
import { shuffled } from "@/lib/shuffled"
import { toast } from "@/lib/toast"
import { useBackKeys } from "@/lib/useBackKeys"
import { duration } from "@/mix/wall"
import { isPlayable, usePlayerStore } from "@/stores/playerStore"
import { searchOnYouTube, useReadySource } from "@/stores/youtubeStore"
import type { Song } from "@/types"
import "./looking-back.css"

/** rows of each list */
const ROWS = 10

interface RaysProps {
  bars: Bar[]
  /** what the line over them says while none is pointed at */
  most: (bar: Bar) => string
  onPick?: (key: string) => void
}

/** Light standing side by side, as high as what it stands for. */
function Rays({ bars, most, onPick }: RaysProps) {
  const [at, setAt] = useState<number | null>(null)
  const highest = bars.reduce((best, bar) => (bar.ms > best.ms ? bar : best), bars[0])
  const pointed = at === null ? null : bars[at]
  return (
    <figure className="rays">
      <figcaption>{pointed ? `${pointed.name}: ${pointed.ms ? howLong(pointed.ms) : "nothing"}` : most(highest)}</figcaption>
      <ol onPointerLeave={() => setAt(null)}>
        {bars.map((bar, i) => {
          const said = `${bar.name}: ${bar.ms ? howLong(bar.ms) : "nothing"}`
          const ray = <i style={{ height: `${(100 * bar.ms) / Math.max(1, highest.ms)}%`, animationDelay: `${Math.min(i * 18, 400)}ms` }} />
          return (
            <li key={bar.key} onPointerEnter={() => setAt(i)} data-at={i === at || undefined}>
              {onPick && bar.ms ? (
                <button type="button" aria-label={said} onClick={() => onPick(bar.key)} onFocus={() => setAt(i)} onBlur={() => setAt(null)}>{ray}</button>
              ) : (
                <span><span className="sr-only">{said}</span>{ray}</span>
              )}
              <small aria-hidden="true">{bar.short}</small>
            </li>
          )
        })}
      </ol>
    </figure>
  )
}

interface RowProps {
  at: number
  song?: Song
  name: string
  by?: string
  much: string
  onPress?: () => void
  /** none for what is not in the library */
  target: () => Target | null
}

function Row({ at, song, name, by, much, onPress, target }: RowProps) {
  return (
    <li>
      <div className="back-row" {...(onPress && { role: "button", tabIndex: 0, onClick: onPress })} {...menuProps(target)} onKeyDown={(e) => onPress && onPressKeys(e, onPress)}>
        <span className="back-place">{at + 1}</span>
        {song && <AlbumArt song={song} size="sm" className="rounded-sm" />}
        <span className="back-name">
          <b>{name}</b>
          {by && <span>{by}</span>}
        </span>
        <span className="back-much">{much}</span>
      </div>
    </li>
  )
}

const List = ({ title, children }: { title: string; children: ReactNode }) => (
  <section>
    <h2 className="sec-title">{title}</h2>
    <ol>{children}</ol>
  </section>
)

export function LookingBack({ onBack }: { onBack: () => void }) {
  const [now] = useState(() => new Date())
  const [key, setKey] = useState(() => firstPeriod(now))
  const [read, setRead] = useState<{ key: string; back: Back } | null>(null)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const playSong = usePlayerStore((s) => s.playSong)
  const first = read?.back.first ?? null
  useBackKeys(onBack)

  const load = useCallback((key: string, first: number | null) => {
    let over = false
    lookBack(periodOf(key, first, now)).then(
      (back) => {
        if (over) return
        // heard for the first time this year: there is no last one to look back on
        if (!back.plays && back.first !== null && !periodKeys(back.first, now).includes(key)) return setKey(String(now.getFullYear()))
        setFailed(false)
        setRead({ key, back })
      },
      () => !over && setFailed(true),
    )
    return () => {
      over = true
    }
  }, [now])
  // eslint-disable-next-line react-hooks/exhaustive-deps, aurora/no-new-effect -- asks the server. `first` is only for all time, which can be chosen once it is known: no reason to ask again
  useEffect(() => load(key, first), [key, load])

  const back = read?.back
  const period = periodOf(read?.key ?? key, first, now)
  const songs = useMemo(() => back?.top_songs.map((one) => one.song) ?? [], [back])
  const artists = useMemo(() => artistsHeard(back?.credits ?? []), [back])
  const options = useMemo(() => (first === null ? [] : periodKeys(first, now).map((value) => ({ value, label: periodOf(value, first, now).label }))), [first, now])

  const play = (song?: Song, mixed = false) => {
    const playable = (mixed ? shuffled(songs) : songs).filter(isPlayable)
    if (playable.length) playSong(song && playable.includes(song) ? song : playable[0], playable)
  }
  // what is in no library is looked for where it was heard
  const source = useReadySource()
  const outside = (words: string) => (source ? () => searchOnYouTube(words) : undefined)
  const save = async () => {
    if (!back) return
    setSaving(true)
    try {
      const { savePicture } = await import("./backPicture")
      await savePicture({ period, back, artists })
    } catch {
      toast.error("The picture could not be made")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="pb-4">
      <ViewHeader
        above={<button type="button" className="shelf-back" aria-label="Back to History" title="Back to History" onClick={onBack}><ChevronLeft className="h-5 w-5" aria-hidden="true" /></button>}
        title={period.label}
        count={back ? "Looking back" : "\u00a0"}
        onPlay={songs.length ? () => play() : undefined}
        onShuffle={songs.length ? () => play(undefined, true) : undefined}
        playLabel="Play the songs you played most"
        shuffleLabel="Shuffle the songs you played most"
        shelf={{ songs, onPlay: (song) => play(song) }}
        pending={!back && !failed}
        roomy
        tools={
          <>
            {options.length > 1 && (
              <Dropdown
                label="Time"
                value={key}
                onChange={setKey}
                options={options}
                face={<><CalendarDays className="h-4 w-4" aria-hidden="true" /><span className="head-word">Another time</span></>}
                align="end"
                className="tool"
              />
            )}
            {!onAndroid && !!back?.plays && (
              <button type="button" className="tool" title="Save as a picture" disabled={saving} aria-busy={saving || undefined} onClick={() => void save()}>
                <ImageDown className="h-4 w-4" aria-hidden="true" />
                <span className="head-word">Save picture</span>
              </button>
            )}
          </>
        }
      />
      {failed ? (
        <Nothing place={{ kind: "unreadable", what: "history" }} onAction={() => load(key, first)} />
      ) : back && !back.listened_ms ? (
        <Nothing place={{ kind: "history" }} />
      ) : back ? (
        <div className="back" key={read.key}>
          <p className="back-say">
            You listened for <b>{howLong(back.listened_ms)}</b>.
          </p>
          <p className="back-more">
            {count(back.songs, "song")} by {count(artists.length, "artist")}.
            {back.new_songs > 0 && ` You heard ${count(back.new_songs, "song")} for the first time.`}
          </p>
          <div className="back-when">
            <Rays
              bars={timeLine(period, back, now)}
              most={(bar) => `Most in ${bar.name}`.replace(/^Most in (?=\d)/, period.step === "day" ? "Most on " : "Most in ")}
              onPick={period.step === "day" ? undefined : setKey}
            />
            <Rays bars={hourLine(back.hours)} most={(bar) => `Mostly from ${bar.name}`} />
          </div>
          <div className="back-lists">
            <List title="Songs">
              {back.top_songs.slice(0, ROWS).map(({ song, plays }, i) => (
                <Row key={song.id} at={i} song={song} name={song.title} by={displayArtist(song)} much={count(plays, "play")} onPress={() => play(song)} target={() => songsTarget([song])} />
              ))}
            </List>
            <List title="Albums">
              {back.top_albums.slice(0, ROWS).map(({ album, artist, song, listened_ms }, i) => {
                const target = () => (song.guest ? null : albumTarget({ name: album, artist }))
                return <Row key={song.id} at={i} song={song} name={album} by={artist} much={duration(listened_ms / 1000)} onPress={song.guest ? outside(`${album} ${artist}`) : () => run("album", target()!)} target={target} />
              })}
            </List>
            <List title="Artists">
              {artists.slice(0, ROWS).map(({ name, listened_ms, here }, i) => {
                const target = () => (here ? artistTarget(name) : null)
                return <Row key={name} at={i} name={name} much={duration(listened_ms / 1000)} onPress={here ? () => run("artist", target()!) : outside(name)} target={target} />
              })}
            </List>
          </div>
        </div>
      ) : null}
    </div>
  )
}
