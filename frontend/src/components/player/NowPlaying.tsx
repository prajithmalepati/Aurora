/* Now Playing, laid over the stage: the covers are drawn by the scene; this holds the title, the way back, the light
   switch and the places where the queue's covers can be pressed. */
import { phoneShape } from "@/lib/phone"
import { useEffect, useRef } from "react"
import { ChevronDown } from "lucide-react"
import { displayArtist } from "@/lib/displayArtist"
import { isGuest } from "@/lib/guestSongs"
import { moveCover, pressCover } from "@/components/player/carryCover"
import { swipeSong } from "@/components/player/swipeSong"
import { SkyLyrics } from "@/components/player/SkyLyrics"
import { Choice } from "@/components/settings/controls"
import "@/components/settings/settings.css"
import { stage } from "@/night/appStage"
import { indexAfter, standingPlaces } from "@/night/carry"
import { Cover } from "@/night/Cover"
import type { SceneFrame } from "@/night/scene"
import { useTop } from "@/night/useTop"
import { useStage } from "@/night/stage"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { artistTarget, queueTarget } from "@/components/menu/targets"
import { usePanelStore } from "@/stores/panelStore"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { useSongStore } from "@/stores/songStore"
import type { Song } from "@/types"

/** Move each button to where the scene drew its cover. Styles only: this runs with every frame. The current cover
 *  has its button only where it has to be shown as a plain picture. */
function place(buttons: Map<number, HTMLButtonElement>, frame: SceneFrame, current: number, flat: boolean) {
  const { held } = useStage.getState()
  for (const [index, button] of buttons) {
    // with a cover in the hand the scene has the queue as it would be
    const at = held ? indexAfter(index, held) : index
    // a short queue on repeat stands a song more than once: the button goes on the one in the hand, or the nearest
    const spot = frame.queue.filter((q) => q.index === at).sort((a, b) => (b.up ?? 0) - (a.up ?? 0) || a.away - b.away)[0]
    const hidden = !spot || spot.alpha < 0.5 || (index === current && !flat)
    if (button.hidden !== hidden) button.hidden = hidden
    if (hidden || !spot) continue
    button.style.zIndex = String((spot.up ?? 0) > 0.4 ? 20 : 10 - Math.round(spot.away))
    const seen = spot.alpha > 0.995 ? "" : spot.alpha.toFixed(2)
    if (button.style.opacity !== seen) button.style.opacity = seen
    const box = `translate(${(spot.x - spot.size / 2).toFixed(1)}px, ${(spot.y - spot.size / 2).toFixed(1)}px)`
    if (button.style.transform === box) continue
    button.style.transform = box
    button.style.width = button.style.height = `${spot.size}px`
  }
}

/** The covers of the queue, each a button that plays it, and that can be carried to another place. */
function QueueCovers({ flat }: { flat: boolean }) {
  const queue = usePlayerStore((s) => s.queue)
  const index = usePlayerStore((s) => s.queueIndex)
  // repeat-all: the queue has no ends, so neither do the standing covers
  const loop = usePlayerStore((s) => s.repeatMode === "all" && s.queue.length > 1)
  const jumpTo = usePlayerStore((s) => s.jumpTo)
  const held = useStage((s) => s.held)
  const buttons = useRef(new Map<number, HTMLButtonElement>())
  const frame = useRef<SceneFrame | null>(null)

  useEffect(
    () =>
      stage.onFrame((next) => {
        frame.current = next
        place(buttons.current, next, usePlayerStore.getState().queueIndex, useStage.getState().flat)
      }),
    [],
  )
  // new buttons take their places without waiting for the scene to move
  useEffect(() => {
    if (frame.current) place(buttons.current, frame.current, index, flat)
  }, [queue, index, flat, loop, held])

  // one button for each song, however often a short queue goes round
  const places = standingPlaces(queue.length, index, loop, held)
  return [...places].sort(([a], [b]) => a - b).map(([at, away]) => {
    const song = queue[at]
    const menu = menuProps(() => queueTarget(song, at, at === index))
    return (
      <button
        key={at}
        ref={(element) => {
          if (element) buttons.current.set(at, element)
          return () => void buttons.current.delete(at)
        }}
        className="night-queued"
        hidden
        data-cover-at={at}
        data-away={away}
        data-current={at === index || undefined}
        data-held={held?.from === at || undefined}
        aria-hidden={at === index || undefined}
        tabIndex={at === index ? -1 : undefined}
        onClick={() => jumpTo(at)}
        {...menu}
        onPointerDown={(e) => {
          menu.onPointerDown(e)
          pressCover(e, at)
        }}
        onKeyDown={(e) => {
          menu.onKeyDown(e)
          moveCover(e, at, away)
        }}
        aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
        aria-label={`Play ${song.title} by ${displayArtist(song)}${away === 1 ? ", up next" : ""}`}
      >
        {flat && <Cover song={song} large />}
        {at !== index && (
          <span className="night-caption">
            {away === 1 && "Up next"}
            <b title={away === 1 ? song.title : undefined}>{song.title}</b>
            {away !== 1 && displayArtist(song)}
          </span>
        )}
      </button>
    )
  })
}

// on a phone lying down the cover comes right to the words: room between them
const standAbove = (top: number) => stage.setTitleTop(phoneShape() === "wide" ? top - 10 : top)

function Title({ song }: { song: Song }) {
  const words = useRef<HTMLDivElement>(null)
  useTop(words, standAbove)
  const album = song.album && song.album !== song.title ? song.album : null
  const size = song.title.length > 34 ? "xl" : song.title.length > 20 ? "l" : undefined
  const target = () => queueTarget(song, usePlayerStore.getState().queueIndex, true)
  return (
    <div className="night-title has-more" ref={words} {...menuProps(target)}>
      <h2 data-size={size}>{song.title || "Untitled"}</h2>
      <p className="relative">
        <span className="night-of">
          <span {...menuProps(() => (isGuest(song) ? null : artistTarget(song.artist)))}>{displayArtist(song)}</span>
          {[album, song.year].filter(Boolean).map((part) => `, ${part}`)}
        </span>
        <MoreButton target={target} label={`More for ${song.title}`} className="!absolute -top-0.5 left-full ml-1" />
      </p>
    </div>
  )
}

const LIGHT = [["full", "Full"], ["calm", "Calm"], ["off", "Off"]] as const

/** Chosen with the pointer, the switch keeps no focus: Space goes on playing and pausing. */
const keysOnly = ({ target }: { target: HTMLElement }) => {
  if (!target.matches(":focus-visible")) target.blur()
}

/** The light show of Settings > Look, where it can be judged. */
function LightSwitch() {
  const lightShow = useSettingsStore((s) => s.lightShow)
  const setLightShow = useSettingsStore((s) => s.setLightShow)
  const queueOpen = usePanelStore((s) => s.open === "queue")
  return (
    <div className="night-light" data-beside={queueOpen || undefined} onFocus={keysOnly}>
      <span aria-hidden="true">Light show</span>
      <Choice name="light-show-here" label="Light show" value={lightShow} options={LIGHT} onChange={setLightShow} />
    </div>
  )
}

/** Focus goes to "Back" on opening and returns to where it was on closing. */
function useFocusInAndBack(open: boolean) {
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    back.current?.focus({ preventScroll: true, focusVisible: false })
    return () => opener?.focus({ preventScroll: true, focusVisible: false })
  }, [open])
  return back
}

export function NowPlaying() {
  const lifted = useStage((s) => s.lifted)
  const flat = useStage((s) => s.flat)
  const song = usePlayerStore((s) => s.currentSong)
  const view = useSongStore((s) => s.view)
  const back = useFocusInAndBack(lifted)

  useEffect(() => {
    stage.setGlass("back", back.current, { r: 21, frost: 3.4 })
    return () => stage.setGlass("back", null)
  }, [back])

  // going anywhere else closes it
  useEffect(() => stage.lift(false), [view])

  return (
    <section className="night-now" data-flat={flat || undefined} aria-label="Now playing" inert={!lifted} onPointerDownCapture={swipeSong}>
      <button ref={back} className="night-back" onClick={() => stage.lift(false)}>
        <ChevronDown size={18} strokeWidth={2} />
        Back
      </button>
      <LightSwitch />
      <QueueCovers flat={flat} />
      {song && <Title key={song.id} song={song} />}
      {song && <SkyLyrics songId={song.id} />}
    </section>
  )
}
