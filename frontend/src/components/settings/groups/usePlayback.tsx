import { usePanelStore } from "@/stores/panelStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { Action, Choice, Slider, Switch } from "../controls"
import { onAndroid } from "@/lib/android"
import { CURVES } from "@/lib/fadeCurves"
import { FLAT, sameGains } from "@/lib/equalizer"
import { Curves } from "../Curves"
import { EqualizerPanel } from "../EqualizerPanel"
import { FadePicture } from "../FadePicture"
import { differs, type Setting } from "../setting"

const LENGTHS: [number, string][] = [[3, "Short"], [5, "Medium"], [8, "Long"], [12, "Very long"]]

/** The sleep timer lives in the queue panel: this opens it. */
function openQueue() {
  const panel = usePanelStore.getState()
  if (panel.open !== "queue") panel.toggle("queue")
}

const inShell = () => "__TAURI_INTERNALS__" in window
/** Aurora's own engine is only in the app; while developing, `?equalizer` shows its panel in a browser too. */
const showsEqualizer = () => inShell() || (import.meta.env.DEV && new URLSearchParams(window.location?.search).has("equalizer"))

/** With the usual engine it says what it needs, and offers it. */
function equalizerSetting({ equalizer, setEqualizer, audioEngine, setAudioEngine }: ReturnType<typeof useSettingsStore.getState>): Setting {
  const about = { id: "equalizer", group: "playback", section: "Tone", name: "Equalizer", words: "eq bass treble highs lows voices bands sound tone preset flat boost" } as const
  if (audioEngine !== "native") {
    const change = () => setAudioEngine("native")
    return { ...about, line: "Needs Aurora's own sound engine (beta). It plays from the next song on.", control: <Action onClick={change}>Switch engine</Action>, press: change }
  }
  const { on, gains } = equalizer
  const toggle = () => setEqualizer({ on: !on, gains })
  return {
    ...about,
    line: "More or less of the low, middle and high notes, the same for every song.",
    control: <Switch label="Equalizer" on={on} onChange={toggle} />,
    press: toggle,
    ...(on || !sameGains(gains, FLAT) ? { reset: () => setEqualizer({ on: false, gains: FLAT }), restore: () => setEqualizer(equalizer) } : {}),
    below: on ? <EqualizerPanel gains={gains} onChange={(next) => setEqualizer({ on, gains: next })} /> : undefined,
  }
}

export function usePlayback(): Setting[] {
  const s = useSettingsStore()
  const fades = s.crossfadeEnabled
  const shape = CURVES.find((c) => c.value === s.crossfadeCurve)!
  const native = s.audioEngine === "native"
  const settings: Setting[] = [
    {
      id: "fade", group: "playback", section: "From song to song", name: "Fade between songs",
      line: "The end of one song runs into the start of the next, also when you press Next.", words: "crossfade transition blend gap gapless mix",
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
      id: "continue", group: "playback", section: "From song to song", name: "Keep playing", line: "When the queue ends, more songs follow: similar ones after a song from YouTube, otherwise songs of your library that go with what played.",
      words: "continue autoplay endless radio similar stop end", control: <Switch label="Keep playing" on={s.continuePlayback} onChange={s.setContinuePlayback} />,
      press: () => s.setContinuePlayback(!s.continuePlayback),
      ...differs(s.continuePlayback, true, s.setContinuePlayback),
    },
    {
      id: "sleep", group: "playback", section: "From song to song", name: "Sleep timer", line: "Stops the music after a while. It is in the queue.",
      words: "stop pause bed night later minutes off", control: <Action onClick={openQueue}>Open queue</Action>, press: openQueue,
    },
    {
      id: "loudness", group: "playback", section: "Loudness", name: "Same loudness",
      line: {
        off: "Every song as it was made.",
        track: "Songs sound equally loud, where their files say how loud they are.",
        album: "Like “By song”, but an album keeps its own quiet and loud songs.",
      }[s.replaygainMode],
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
  if (showsEqualizer()) settings.splice(settings.findIndex((x) => x.id === "trims"), 0, equalizerSetting(s))
  if (inShell()) {
    settings.push({
      id: "engine", group: "playback", more: true, name: "Aurora's own sound engine for every song (beta)", line: "Off, Aurora uses it only for songs the usual engine cannot open, such as some FLAC files.",
      words: "native engine hi-res hires flac web audio", control: <Switch label="Aurora's own sound engine" on={native} onChange={(on) => s.setAudioEngine(on ? "native" : "web")} />,
      press: () => s.setAudioEngine(native ? "web" : "native"),
      ...differs(s.audioEngine, "web", s.setAudioEngine),
    })
  }
  // a phone plays with Android's own player: no fade from song to song, no choice of engine and no equalizer
  return onAndroid ? settings.filter((s) => !s.id.startsWith("fade") && !["engine", "equalizer"].includes(s.id)) : settings
}
