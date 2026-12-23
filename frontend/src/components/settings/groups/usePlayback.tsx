import { useSettingsStore } from "@/stores/settingsStore"
import { Choice, Slider, Switch } from "../controls"
import { CURVES } from "@/lib/fadeCurves"
import { Curves } from "../Curves"
import { FadePicture } from "../FadePicture"
import { differs, type Setting } from "../setting"

const LENGTHS: [number, string][] = [[3, "Short"], [5, "Medium"], [8, "Long"], [12, "Very long"]]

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
      ...differs(fades, true, s.setCrossfadeEnabled),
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
      ...differs(s.crossfadeDuration, 5, s.setCrossfadeDuration),
    },
    {
      id: "fade-shape", group: "playback", section: "From song to song", name: "Shape of the fade", line: shape.line, idle: !fades && "Only with “Fade between songs”.",
      words: "crossfade curve linear equal power equalpower overlap lagged",
      ...differs(s.crossfadeCurve, "equalpower", s.setCrossfadeCurve),
      below: <Curves name="fade-shape" value={s.crossfadeCurve} onChange={s.setCrossfadeCurve} />,
    },
    {
      id: "continue", group: "playback", section: "From song to song", name: "Keep playing", line: "When an album or playlist ends, songs from your library follow.",
      words: "continue autoplay endless radio stop end", control: <Switch label="Keep playing" on={s.continuePlayback} onChange={s.setContinuePlayback} />,
      press: () => s.setContinuePlayback(!s.continuePlayback),
      ...differs(s.continuePlayback, true, s.setContinuePlayback),
    },
    {
      id: "loudness", group: "playback", section: "Loudness", name: "Same loudness",
      line: { off: "Every song as it was made.", track: "Quiet and loud songs sound equally loud.", album: "Albums keep their own quiet and loud songs." }[s.replaygainMode],
      words: "replaygain normalize normalise volume level gain loud quiet track album",
      control: <Choice name="loudness" label="Same loudness" value={s.replaygainMode} onChange={s.setReplaygainMode} options={[["off", "Off"], ["track", "By song"], ["album", "By album"]]} />,
      ...differs(s.replaygainMode, "track", s.setReplaygainMode),
    },
    {
      id: "trims", group: "playback", more: true, name: "Use your cuts", line: "In playlists, songs start and end where you cut them.", words: "trim trims start end respect",
      control: <Switch label="Use your cuts" on={s.respectTrims} onChange={s.setRespectTrims} />,
      press: () => s.setRespectTrims(!s.respectTrims),
      ...differs(s.respectTrims, true, s.setRespectTrims),
    },
  ]
  if ("__TAURI_INTERNALS__" in window) {
    settings.push({
      id: "engine", group: "playback", more: true, name: "Aurora's own sound engine for every song (beta)", line: "Off, it plays only the songs the usual engine cannot open.",
      words: "native engine hi-res hires flac web audio", control: <Switch label="Aurora's own sound engine" on={native} onChange={(on) => s.setAudioEngine(on ? "native" : "web")} />,
      press: () => s.setAudioEngine(native ? "web" : "native"),
      ...differs(s.audioEngine, "web", s.setAudioEngine),
    })
  }
  return settings
}
