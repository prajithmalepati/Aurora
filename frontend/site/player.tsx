/* The app's own player bar, with its own seek bar, put on the page. The glass under it is drawn by the scene. */
import { Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume1, Volume2, VolumeX } from "lucide-react"
import { SeekString, type SeekStringProps } from "@/night/SeekString"
import { squircle } from "@/night/shape"

export interface PlayerProps {
  title: string
  artist: string
  /** the small line under them */
  note: string
  cover: string
  sounding: boolean
  shuffled: boolean
  /** the same song again and again */
  again: boolean
  volume: number
  seek: SeekStringProps
  playPause: () => void
  go: (by: number) => void
  shuffle: () => void
  repeat: () => void
  setVolume: (volume: number) => void
}

const MINI_CLIP = squircle(48, 48, 12)

export function Player(props: PlayerProps) {
  const { sounding, shuffled, again, volume, go } = props
  const percent = Math.round(volume * 100)
  const Speaker = percent === 0 ? VolumeX : percent < 45 ? Volume1 : Volume2
  const Round = again ? Repeat1 : Repeat
  return (
    <div className="night-bar" role="group" aria-label="Player">
      <div className="night-who">
        <span className="night-mini" style={{ clipPath: MINI_CLIP }}>
          <img src={props.cover} alt="" width={48} height={48} />
        </span>
        <span className="night-tx">
          <b>{props.title}</b>
          <em>{props.artist}</em>
          <small className="night-quality">{props.note}</small>
        </span>
      </div>
      <div className="night-tp">
        <button className="night-ib night-toggle" data-on={shuffled || undefined} onClick={props.shuffle} aria-label={shuffled ? "Shuffle on" : "Shuffle off"}>
          <Shuffle size={16} strokeWidth={1.75} />
        </button>
        <button className="night-ib" onClick={() => go(-1)} aria-label="Previous">
          <SkipBack size={20} fill="currentColor" strokeWidth={2} />
        </button>
        <button className="night-pp" onClick={props.playPause} aria-label={sounding ? "Pause" : "Play"}>
          {sounding ? <Pause size={22} fill="currentColor" strokeWidth={0} /> : <Play size={22} fill="currentColor" strokeWidth={0} className="night-play" />}
        </button>
        <button className="night-ib" onClick={() => go(1)} aria-label="Next">
          <SkipForward size={20} fill="currentColor" strokeWidth={2} />
        </button>
        <button className="night-ib night-toggle" data-on onClick={props.repeat} aria-label={again ? "Repeat one" : "Repeat all"}>
          <Round size={16} strokeWidth={1.75} />
        </button>
      </div>
      <SeekString className="night-sk" {...props.seek} />
      <div className="night-side">
        <div className="night-vol">
          <button className="night-ib" onClick={() => props.setVolume(volume > 0 ? 0 : 1)} aria-label={volume > 0 ? "Mute" : "Unmute"}>
            <Speaker size={19} strokeWidth={1.75} />
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(event) => props.setVolume(Number(event.target.value))}
            style={{ ["--p" as string]: `${percent}%` }}
            aria-label="Volume"
          />
          <span className="night-percent">{percent}%</span>
        </div>
      </div>
    </div>
  )
}
