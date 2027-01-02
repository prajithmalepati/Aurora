/* The seek string wired to the player. It renders when the store's position does, four times a second; the frames in
   between are drawn by SeekString without React. */
import { useEffect, useState } from "react"
import { usePhone } from "@/lib/phone"
import { coverUrls } from "@/night/covers"
import { followLevels } from "@/night/followLevels"
import type { Levels } from "@/night/levels"
import { paletteFor, paletteShown, type Palette } from "@/night/palette"
import { playerPosition } from "@/night/playerClock"
import { useStage } from "@/night/stage"
import { SeekString } from "@/night/SeekString"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import type { Song } from "@/types"

function useLevels({ id, source, external_id }: Song): Levels | null {
  const [held, setHeld] = useState<{ id: number; levels: Levels | null } | null>(null)
  useEffect(() => followLevels({ id, source, external_id }, (levels) => setHeld({ id, levels })), [id, source, external_id])
  return held?.id === id ? held.levels : null
}

function useCoverPalette(url: string | null): Palette {
  const [held, setHeld] = useState<{ url: string; palette: Palette | null } | null>(null)
  useEffect(() => {
    let current = true
    const keep = (palette: Palette | null) => current && url && setHeld({ url, palette })
    if (url) void paletteFor(url).then(keep, () => keep(null))
    return () => {
      current = false
    }
  }, [url])
  return paletteShown(url, held)
}

export function PlayerSeek({ song, hasSong, seekTo }: { song: Song; hasSong: boolean; seekTo: (s: number) => void }) {
  const position = usePlayerStore((s) => s.seek)
  const duration = usePlayerStore((s) => s.duration)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const isBuffering = usePlayerStore((s) => s.isBuffering)
  const mode = useSettingsStore((s) => s.lightShow)
  const large = useStage((s) => s.lifted)
  const phone = usePhone() !== null
  const levels = useLevels(song)
  const palette = useCoverPalette(coverUrls(song).thumbUrl)
  const seconds = (ms: number | undefined) => (ms && ms > 0 ? ms / 1000 : undefined)

  return (
    <SeekString
      className="night-sk"
      position={position}
      getPosition={playerPosition}
      duration={duration}
      playing={isPlaying}
      onSeek={seekTo}
      levels={levels}
      palette={palette}
      mode={mode}
      large={large}
      groove={large && phone}
      buffering={hasSong && isBuffering}
      trimStart={seconds(song.start_time_ms)}
      trimEnd={seconds(song.end_time_ms)}
      disabled={!hasSong}
    />
  )
}
