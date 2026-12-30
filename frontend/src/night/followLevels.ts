/* The levels of a song from the server. Those of a file come once. A song that is still coming has some of them, and is
   asked again while it plays, until they are all there. */
import { askServer } from "@/lib/api"
import { levelsPath } from "@/lib/songSource"
import { usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"
import { decodeLevels, type Levels } from "./levels"

/** ms until it is asked again: soon while more comes, then less often */
const SOON = 500
const LATEST = 3000
/** songs whose levels are kept */
const CAP = 12

type Hear = (levels: Levels | null) => void

async function fetchLevels(path: string): Promise<Levels | null> {
  const res = await askServer(path)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`levels: ${res.status}`)
  const { data } = (await res.json()) as { data: { hz: number; frames: number; levels: string; whole?: boolean } }
  return decodeLevels(data.hz, data.frames, data.levels, data.whole === false)
}

/** Resolves when the player plays. */
const whenPlaying = () =>
  new Promise<void>((done) => {
    if (usePlayerStore.getState().isPlaying) return done()
    const stop = usePlayerStore.subscribe((s) => {
      if (!s.isPlaying) return
      stop()
      done()
    })
  })

class Followed {
  private levels: Levels | null = null
  /** the server has answered, and there is no more to come */
  private done = false
  private asking = false
  private wait = SOON
  private hears = new Set<Hear>()
  private path: string

  constructor(path: string) {
    this.path = path
  }

  join(hear: Hear): () => void {
    this.hears.add(hear)
    if (this.done || this.levels) queueMicrotask(() => this.hears.has(hear) && hear(this.levels))
    void this.ask()
    return () => void this.hears.delete(hear)
  }

  private tell(): void {
    for (const hear of this.hears) hear(this.levels)
  }

  private async ask(): Promise<void> {
    if (this.asking) return
    this.asking = true
    while (!this.done && this.hears.size) {
      let more: Levels | null
      try {
        more = await fetchLevels(this.path)
      } catch {
        // draw the gentle motion for now; a song that is still coming, or somebody who comes later, asks again
        if (!this.levels?.coming) {
          this.tell()
          break
        }
        more = this.levels
      }
      this.done = !more?.coming
      const grew = (more?.frames ?? 0) > (this.levels?.frames ?? 0)
      if (this.done || grew) {
        this.levels = more
        this.tell()
      }
      if (this.done) break
      this.wait = grew ? SOON : Math.min(LATEST, this.wait * 1.5)
      await new Promise((done) => setTimeout(done, this.wait))
      await whenPlaying()
    }
    this.asking = false
  }
}

const followed = new Map<number, Followed>()

/** `hear` is told the levels of a song, null when there are none, and again whenever there is more of them.
 *  Returns what ends it. */
export function followLevels(song: Pick<Song, "id" | "source" | "external_id">, hear: Hear): () => void {
  const path = levelsPath(song)
  if (!path) {
    queueMicrotask(() => hear(null))
    return () => {}
  }
  const of = followed.get(song.id) ?? new Followed(path)
  followed.delete(song.id)
  followed.set(song.id, of)
  if (followed.size > CAP) followed.delete(followed.keys().next().value as number)
  return of.join(hear)
}
