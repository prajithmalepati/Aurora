import { useState, useLayoutEffect, useRef } from "react"
import { getBaseUrl, withToken } from "@/lib/api"
import { coverSrc, type CoverSize } from "@/lib/songSource"
import { toSceneCover, type CoverSong } from "@/night/covers"

const SIZE_CLASSES: Record<string, string> = {
  sm: "w-10 h-10 text-[17px]",
  md: "w-14 h-14 text-[22px]",
  lg: "w-[120px] h-[120px] text-[44px]",
  fill: "w-full h-full text-[28px]",
}

/** A cover is fetched as small as it is shown: a full one is decoded on the thread that scrolls. */
const THUMB: Record<AlbumArtProps["size"], CoverSize> = { sm: 160, md: 160, lg: 480, fill: 480 }

/** A picture that did not come is asked for again after these, in ms. */
const AGAIN_MS = [4000, 20_000]

interface AlbumArtProps {
  song: CoverSong
  size: "sm" | "md" | "lg" | "fill"
  className?: string
  style?: React.CSSProperties
}

export function AlbumArt({ song, size, className = "", style }: AlbumArtProps) {
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState(false)
  const tries = useRef(0)
  const imgRef = useRef<HTMLImageElement>(null)

  // the same lettered sleeve as the player bar and the wall
  const sleeve = toSceneCover(song)
  // Base URL read at render time: the sidecar can move to a new port
  const src = song.album_art_path
    ? withToken(`${getBaseUrl()}/api/album-art/${encodeURIComponent(song.album_art_path)}?size=${THUMB[size]}`)
    : coverSrc(song, THUMB[size])
  const showImg = !!src && !error

  // before paint, so that a cover already at hand does not fade in again in every row that scrolls up
  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset load state when the image source changes
    setError(false)
    tries.current = 0
    if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      setLoaded(true)
    } else {
      setLoaded(false)
    }
  }, [src])

  return (
    <div
      className={`relative grid place-items-center ${SIZE_CLASSES[size]} rounded-md flex-shrink-0 overflow-hidden ${className}`}
      style={{ background: `oklch(.32 .07 ${sleeve.hue})`, ...style }}
      aria-hidden="true"
    >
      {!showImg && sleeve.letter}
      {showImg && (
        <img
          ref={imgRef}
          src={src}
          alt=""
          loading="lazy"
          fetchPriority="low"
          decoding="async"
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={() => {
            setError(true)
            const wait = AGAIN_MS[tries.current++]
            if (wait) setTimeout(() => setError(false), wait)
          }}
          className="absolute inset-0 w-full h-full object-cover"
          style={{ opacity: loaded ? 1 : 0, transition: "opacity 200ms ease" }}
        />
      )}
    </div>
  )
}
