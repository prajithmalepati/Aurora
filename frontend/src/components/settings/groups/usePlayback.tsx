import { useSettingsStore } from "@/stores/settingsStore"
import { Choice, Slider, Switch } from "../controls"
import { CURVES, fadeAt } from "../fadeCurves"
import { FadePicture } from "../FadePicture"
import type { Setting } from "../setting"

const LENGTHS: [number, string][] = [[3, "Short"], [5, "Medium"], [8, "Long"], [12, "Very long"]]

const line = (values: number[]) => values.map((v, i) => `${i ? "L" : "M"}${(i / (values.length - 1)) * 80} ${36 - v * 32}`).join("")
const POINTS = Array.from({ length: 41 }, (_, i) => i / 40)

export function usePlayback(): Setting[] {
  const s = useSettingsStore()
  const fades = s.crossfadeEnabled
  const shape = CURVES.find((c) => c.value === s.crossfadeCurve)!
  const native = s.audioEngine === "native"
  const settings: Setting[] = [
    {
      id: "fade", group: "playback", section: "From song to song", name: "Fade between songs",
      line: "The end of one song runs into the start of the next. With Next it takes one second.", words: "crossfade transition blend gap gapless mix",
      control: <Switch label="Fade between songs" on={fades} onChange={s.setCrossfadeEnabled} />,
      press: () => s.setCrossfadeEnabled(!fades),
      reset: fades ? undefined : () => s.setCrossfadeEnabled(true),
      below: fades ? <FadePicture /> : undefined,
    },
    {
      id: "fade-length", group: "playback", section: "From song to song", name: "Length of the fade", words: "crossfade duration seconds fade time short long gap",
      line: (
        <span className="set-marks">
          {LENGTHS.map(([seconds, name]) => (
            <button key={seconds} type="button" aria-pressed={s.crossfadeDuration === seconds} onClick={() => s.setCrossfadeDuration(seconds)}>{name}</button>
          ))}
        </span>
      ),
      idle: !fades && "Only with “Fade between songs”.",
      control: <Slider label="Length of the fade" value={s.crossfadeDuration} min={1} max={12} text={`${s.crossfadeDuration} s`} onChange={s.setCrossfadeDuration} />,
      reset: s.crossfadeDuration === 5 ? undefined : () => s.setCrossfadeDuration(5),
    },
    {
      id: "continue", group: "playback", section: "From song to song", name: "Keep playing", line: "When an album or playlist ends, songs from your library follow.",
      words: "continue autoplay endless radio stop end", control: <Switch label="Keep playing" on={s.continuePlayback} onChange={s.setContinuePlayback} />,
      press: () => s.setContinuePlayback(!s.continuePlayback),
      reset: s.continuePlayback ? undefined : () => s.setContinuePlayback(true),
    },
    {
      id: "loudness", group: "playback", section: "Loudness", name: "Same loudness",
      line: { off: "Every song as it was made.", track: "Quiet and loud songs sound equally loud.", album: "Albums keep their own quiet and loud songs." }[s.replaygainMode],
      words: "replaygain normalize normalise volume level gain loud quiet track album",
      control: <Choice name="loudness" label="Same loudness" value={s.replaygainMode} onChange={s.setReplaygainMode} options={[["off", "Off"], ["track", "By song"], ["album", "By album"]]} />,
      reset: s.replaygainMode === "track" ? undefined : () => s.setReplaygainMode("track"),
    },
    {
      id: "fade-shape", group: "playback", more: true, name: "Shape of the fade", line: shape.line, idle: !fades && "Only with “Fade between songs”.",
      words: "crossfade curve linear equal power equalpower overlap lagged",
      reset: s.crossfadeCurve === "equalpower" ? undefined : () => s.setCrossfadeCurve("equalpower"),
      below: (
        <div role="radiogroup" aria-label="Shape of the fade" className="curves">
          {CURVES.map(({ value, name }) => (
            <label key={value}>
              <input type="radio" name="fade-shape" checked={s.crossfadeCurve === value} onChange={() => s.setCrossfadeCurve(value)} />
              <svg viewBox="0 0 80 40" aria-hidden="true">
                <path d={line(POINTS.map((t) => fadeAt(value, t)[0]))} />
                <path d={line(POINTS.map((t) => fadeAt(value, t)[1]))} />
              </svg>
              <span>{name}</span>
            </label>
          ))}
        </div>
      ),
    },
    {
      id: "trims", group: "playback", more: true, name: "Use your cuts", line: "In playlists, songs start and end where you cut them.", words: "trim trims start end respect",
      control: <Switch label="Use your cuts" on={s.respectTrims} onChange={s.setRespectTrims} />,
      press: () => s.setRespectTrims(!s.respectTrims),
      reset: s.respectTrims ? undefined : () => s.setRespectTrims(true),
    },
  ]
  if ("__TAURI_INTERNALS__" in window) {
    settings.push({
      id: "engine", group: "playback", more: true, name: "Aurora's own sound engine (beta)", line: "Plays FLAC and studio-quality files the usual one cannot.",
      words: "native engine hi-res hires flac web audio", control: <Switch label="Aurora's own sound engine" on={native} onChange={(on) => s.setAudioEngine(on ? "native" : "web")} />,
      press: () => s.setAudioEngine(native ? "web" : "native"),
      reset: native ? () => s.setAudioEngine("web") : undefined,
    })
  }
  return settings
}
