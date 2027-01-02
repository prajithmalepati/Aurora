/* The light show as three small skies that do what they are called. */
import { useEffect, useRef } from "react"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { followLevels } from "@/night/followLevels"
import { levelsAt, type Levels } from "@/night/levels"
import { stage } from "@/night/appStage"
import { OWN_PALETTE, type RGB } from "@/night/palette"
import { createSmallSkies, SMALL_SKY } from "@/night/smallSkies"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore, type LightShow } from "@/stores/settingsStore"

const WAYS: [LightShow, string, string][] = [
  ["full", "Full", "Moves with the music"],
  ["calm", "Calm", "Drifts slowly, no beat"],
  ["off", "Off", "Dark and still"],
]

const FRAME = 1000 / 30

export function SkyChoice() {
  const lightShow = useSettingsStore((s) => s.lightShow)
  const setLightShow = useSettingsStore((s) => s.setLightShow)
  const aurora = useSettingsStore((s) => s.aurora)
  const song = usePlayerStore((s) => s.currentSong)
  const songId = song?.id
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const skies = createSmallSkies(aurora)
    const canvases = [...box.current!.querySelectorAll("canvas")]
    if (!skies) return
    let levels: Levels | null = null
    const { currentSong } = usePlayerStore.getState()
    const unfollow = currentSong?.id === songId && currentSong ? followLevels(currentSong, (l) => (levels = l)) : () => {}
    let colours: RGB[] = OWN_PALETTE.pal
    const offFrame = stage.onFrame((frame) => (colours = frame.sky))
    const still = window.matchMedia("(prefers-reduced-motion: reduce)")
    let raf = 0
    let last = -FRAME
    let beat = 0
    const draw = (now: number) => {
      raf = still.matches ? 0 : requestAnimationFrame(draw)
      if (now - last < FRAME - 2) return
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      const s = now / 1000
      const { isPlaying, seek } = usePlayerStore.getState()
      // with nothing playing, a slow beat of its own shows what "Full" does
      const [bass] = isPlaying && levels ? levelsAt(levels, seek) : [Math.exp(-((s * 1.4) % 1) * 5) * 0.7]
      beat += (bass * bass - beat) * (1 - Math.exp(-dt / (bass * bass > beat ? 0.04 : 0.28)))
      WAYS.forEach(([way], i) => {
        if (way === "off" && canvases[i].dataset.drawn) return
        skies.draw(way, way === "full" ? s : s * 0.45 + 40, way === "full" ? beat : 0, colours, canvases[i])
        canvases[i].dataset.drawn = "1"
      })
    }
    draw(performance.now())
    return () => {
      cancelAnimationFrame(raf)
      offFrame()
      unfollow()
      canvases.forEach((c) => delete c.dataset.drawn)
      skies.dispose()
    }
  }, [songId, aurora])

  return (
    <div ref={box} role="radiogroup" aria-label="Light show" className="skies">
      {WAYS.map(([way, name, line]) => (
        <label key={way} className="sky">
          <input type="radio" name="light-show" checked={lightShow === way} onChange={() => setLightShow(way)} />
          <span className="sky-picture">
            <canvas width={SMALL_SKY.width} height={SMALL_SKY.height} aria-hidden="true" />
            {song && <AlbumArt song={song} size="fill" className="sky-cover" />}
          </span>
          <span className="sky-name">{name}</span>
          <span className="sky-line">{line}</span>
        </label>
      ))}
    </div>
  )
}
