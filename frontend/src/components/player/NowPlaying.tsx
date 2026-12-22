/* Now Playing, laid over the stage: the covers are drawn by the scene; this holds the title, the way back and the
   places where the queue's covers can be pressed. */
import { useEffect, useRef } from "react"
import { ChevronDown } from "lucide-react"
import { displayArtist } from "@/lib/displayArtist"
import { stage } from "@/night/appStage"
import { Cover } from "@/night/Cover"
import type { SceneFrame } from "@/night/scene"
import { useStage } from "@/night/stage"
import { usePlayerStore } from "@/stores/playerStore"
import { useSongStore } from "@/stores/songStore"
import type { Song } from "@/types"

/** queue places around the current one that the scene can stand up */
const BEHIND = 2
const AHEAD = 5

/** Move each button to where the scene drew its cover. Styles only: this runs with every frame. */
function place(buttons: Map<number, HTMLButtonElement>, frame: SceneFrame, current: number) {
  for (const [index, button] of buttons) {
    const spot = frame.queue.find((q) => q.index === index)
    const hidden = !spot || spot.alpha < 0.5 || index === current
    if (button.hidden !== hidden) button.hidden = hidden
    if (hidden || !spot) continue
    const at = `translate(${(spot.x - spot.size / 2).toFixed(1)}px, ${(spot.y - spot.size / 2).toFixed(1)}px)`
    if (button.style.transform === at) continue
    button.style.transform = at
    button.style.width = button.style.height = `${spot.size}px`
  }
}

/** The covers of the queue, each a button that plays it. */
function QueueCovers({ flat }: { flat: boolean }) {
  const queue = usePlayerStore((s) => s.queue)
  const index = usePlayerStore((s) => s.queueIndex)
  const jumpTo = usePlayerStore((s) => s.jumpTo)
  const buttons = useRef(new Map<number, HTMLButtonElement>())
  const frame = useRef<SceneFrame | null>(null)

  useEffect(
    () =>
      stage.onFrame((next) => {
        frame.current = next
        place(buttons.current, next, usePlayerStore.getState().queueIndex)
      }),
    [],
  )
  // new buttons take their places without waiting for the scene to move
  useEffect(() => {
    if (frame.current) place(buttons.current, frame.current, index)
  }, [queue, index])

  const first = Math.max(0, index - BEHIND)
  return queue.slice(first, index + AHEAD + 1).map((song, i) => {
    const at = first + i
    return (
      <button
        key={at}
        ref={(element) => {
          if (element) buttons.current.set(at, element)
          return () => void buttons.current.delete(at)
        }}
        className="night-queued"
        hidden
        onClick={() => jumpTo(at)}
        aria-label={`Play ${song.title} by ${displayArtist(song)}`}
      >
        {flat && <Cover song={song} large />}
        <span>
          <b>{song.title}</b>
          {displayArtist(song)}
        </span>
      </button>
    )
  })
}

function Title({ song }: { song: Song }) {
  const album = song.album && song.album !== song.title ? song.album : null
  const size = song.title.length > 34 ? "xl" : song.title.length > 20 ? "l" : undefined
  return (
    <div className="night-title" key={song.id}>
      <h2 data-size={size}>{song.title || "Untitled"}</h2>
      <p>{[displayArtist(song), album, song.year].filter(Boolean).join(", ")}</p>
    </div>
  )
}

/** Focus goes to "Back" on opening and returns to where it was on closing. */
function useFocusInAndBack(open: boolean) {
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    back.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
    return () => opener?.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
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
    <section className="night-now" data-flat={flat || undefined} aria-label="Now playing" inert={!lifted}>
      <button ref={back} className="night-back" onClick={() => stage.lift(false)}>
        <ChevronDown size={18} strokeWidth={2} />
        Back
      </button>
      {song && flat && (
        <div className="night-big">
          <Cover song={song} large />
        </div>
      )}
      <QueueCovers flat={flat} />
      {song && <Title song={song} />}
    </section>
  )
}
