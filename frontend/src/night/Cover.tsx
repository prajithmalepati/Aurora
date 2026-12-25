/* One cover as a plain picture, or a lettered sleeve when there is none. */
import { useState } from "react"
import type { CoverSong } from "./covers"
import { toSceneCover } from "./covers"

export function Cover({ song, large = false }: { song: CoverSong; large?: boolean }) {
  const cover = toSceneCover(song)
  const url = large ? cover.heroUrl : cover.thumbUrl
  const [failed, setFailed] = useState<string | null>(null)
  if (url && url !== failed) {
    // the same request mode as the scene's, or one would be refused what the other cached
    return <img src={url} alt="" fetchPriority="low" crossOrigin="anonymous" draggable={false} onError={() => setFailed(url)} />
  }
  return (
    <span className="night-sleeve" style={{ background: `oklch(.32 .07 ${cover.hue})` }} aria-hidden="true">
      {cover.letter}
    </span>
  )
}
