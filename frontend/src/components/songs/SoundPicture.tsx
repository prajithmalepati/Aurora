/* The sound of a file as a picture, pitch over time, and what it says of the file. */
import { memo, useState } from "react"
import { kHz, lookAtSound, soundWords, type Sound } from "@/lib/sound"
import { formatDuration, formatLabel } from "@/lib/utils"
import type { Song } from "@/types"
import "./soundPicture.css"

/** From silence to loud, each lighter than the one before. */
const INKS = [[9, 13, 28], [28, 42, 96], [24, 118, 138], [92, 220, 166], [244, 255, 232]]
/** Bytes of the picture that are as dark and as light as it gets: -96 dB and -8 dB. */
const DARKEST = 51
const LIGHTEST = 238

const COLOURS = Array.from({ length: 256 }, (_, level) => {
  const at = Math.min(Math.max((level - DARKEST) / (LIGHTEST - DARKEST), 0), 1) * (INKS.length - 1)
  const from = Math.min(Math.floor(at), INKS.length - 2)
  return INKS[from].map((part, i) => part + (INKS[from + 1][i] - part) * (at - from)).concat(255)
})

function draw(canvas: HTMLCanvasElement | null, { picture, rows }: Sound) {
  const context = canvas?.getContext("2d")
  if (!canvas || !context) return
  const levels = Uint8Array.from(atob(picture), (c) => c.charCodeAt(0))
  const columns = levels.length / rows
  canvas.width = columns
  canvas.height = rows
  const image = context.createImageData(columns, rows)
  for (let x = 0; x < columns; x++)
    for (let y = 0; y < rows; y++) {
      image.data.set(COLOURS[levels[x * rows + rows - 1 - y]], (y * columns + x) * 4)
    }
  context.putImageData(image, 0, 0)
}

/** Drawn once, not with every letter that is typed above it. */
const Drawn = memo(function Drawn({ sound }: { sound: Sound }) {
  return <canvas ref={(canvas) => draw(canvas, sound)} />
})

const intoView = (part: HTMLElement | null) => part?.scrollIntoView({ block: "nearest" })

/** A number for every 5 kHz, or every 10 where the file has room for many. */
const marks = ({ sample_rate, edge_hz }: Sound) => {
  const top = sample_rate / 2
  const step = top > 30_000 ? 10_000 : 5_000
  const all = Array.from({ length: Math.ceil(top / step) - 1 }, (_, i) => (i + 1) * step)
  // the line of the edge would go through its number
  return all.filter((hz) => Math.abs(hz - (edge_hz ?? 0)) > top * 0.04)
}

export function SoundPicture({ song }: { song: Song }) {
  const [sound, setSound] = useState<Sound | "asking" | "failed" | null>(null)
  const look = () => {
    setSound("asking")
    void lookAtSound(song.id).then(setSound, () => setSound("failed"))
  }
  if (sound === null)
    return (
      <button type="button" className="btn-sec btn-sm justify-self-start mt-1" onClick={look}>
        See the sound of this file
      </button>
    )
  const seen = typeof sound === "object" ? sound : null
  const words = seen && soundWords(seen, song.file_format ? formatLabel(song.file_format) : "This kind of file", song.bit_depth)
  const top = seen ? seen.sample_rate / 2 : 0
  const at = (hz: number) => ({ bottom: `${(hz / top) * 100}%` })
  return (
    <div className="sound">
      {sound !== "failed" && (
        <div ref={intoView} className="sound-picture" role="img" aria-label="Pitches of the song over its length">
          {seen && (
            <>
              <Drawn sound={seen} />
              {marks(seen).map((hz) => <span key={hz} className="sound-mark" style={at(hz)}>{hz / 1000}</span>)}
              {seen.edge_hz !== null && <span className="sound-edge" data-high={seen.edge_hz > top * 0.85 || undefined} style={at(seen.edge_hz)} data-pitch={kHz(seen.edge_hz)} />}
            </>
          )}
        </div>
      )}
      {seen && <div className="sound-time"><span>0:00</span><span>kHz over time</span><span>{formatDuration(song.duration)}</span></div>}
      <div className="sound-says" role="status">
        {words ? (
          <div ref={intoView}>
            <p>{words.says}</p>
            <p>{words.because}</p>
          </div>
        ) : sound === "failed" ? "Aurora cannot read the sound of this file." : "Reading the whole song…"}
      </div>
    </div>
  )
}
