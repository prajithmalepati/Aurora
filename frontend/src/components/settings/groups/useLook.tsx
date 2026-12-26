import { useSyncExternalStore } from "react"
import { BRIGHTNESS, useSettingsStore, type Pulse } from "@/stores/settingsStore"
import { Choice, Slider, Switch } from "../controls"
import { differs, type Setting } from "../setting"
import { SkyChoice } from "../SkyChoice"

const still = window.matchMedia?.("(prefers-reduced-motion: reduce)")
const useStill = () =>
  useSyncExternalStore((f) => (still?.addEventListener("change", f), () => still?.removeEventListener("change", f)), () => still?.matches ?? false, () => false)

export function useLook(): Setting[] {
  const s = useSettingsStore()
  const { lightShow, setLightShow } = s
  const calmSystem = useStill()
  const dark = lightShow === "off" && "There is no light while the light show is off."
  const calm = (lightShow !== "full" || calmSystem) && "Only while the light show is on Full."

  // all of them are on until someone turns them off
  const toggle = (id: string, on: boolean, set: (on: boolean) => void, name: string, line: string, words: string, idle: string | false, section = "The song page"): Setting => ({
    id, group: "look", section, name, line, words, idle,
    control: <Switch label={name} on={on} onChange={set} />,
    press: () => set(!on),
    ...differs(on, true, set),
  })

  return [
    {
      id: "light-show", group: "look", section: "The sky", name: "Light show",
      line: calmSystem ? "Your computer asks for less motion, so the sky keeps calm." : "How the sky follows what you hear.",
      words: "aurora animation motion background visualizer visualiser full calm off dark still battery reduce",
      ...differs(lightShow, "full", setLightShow),
      below: <SkyChoice />,
    },
    {
      id: "sky", group: "look", section: "The sky", name: "Aurora",
      line: s.skyAround ? "Curtains of light behind everything, mirrored in still water." : "It stands above your lists. All around, it goes on behind them.",
      words: "aurora sky horizon background behind lists whole window curtains water look theme",
      idle: false,
      control: <Choice<"above" | "around"> name="sky" label="Aurora" value={s.skyAround ? "around" : "above"} onChange={(v) => s.setSkyAround(v === "around")} options={[["above", "Above lists"], ["around", "All around"]]} />,
      ...differs(s.skyAround, false, s.setSkyAround),
    },
    {
      id: "brightness", group: "look", section: "The sky", name: "Brightness of the sky", line: "Lists and titles stay readable at every step.", words: "aurora bright dark dim light intensity glow",
      idle: dark,
      control: <Slider label="Brightness of the sky" value={s.auroraBrightness} min={BRIGHTNESS.min} max={BRIGHTNESS.max} step={5} text={`${s.auroraBrightness}%`} onChange={s.setAuroraBrightness} />,
      ...differs(s.auroraBrightness, 100, s.setAuroraBrightness),
    },
    {
      id: "pulse", group: "look", section: "The song page", name: "Wave when a song starts", line: "Light runs over the covers once.", words: "pulse ring flash new song",
      idle: calm,
      control: <Choice<Pulse> name="pulse" label="Wave when a song starts" value={s.pulse} onChange={s.setPulse} options={[["off", "Off"], ["soft", "Soft"], ["strong", "Strong"]]} />,
      ...differs(s.pulse, "soft", s.setPulse),
    },
    toggle("covers-move", s.coverBass, s.setCoverBass, "Covers move with the bass", "They lift a little with every beat.", "beat bounce animation motion", calm),
    toggle("covers-ground", s.floorCovers, s.setFloorCovers, "Covers on the ground", "Your library lies under the song that plays.", "floor carpet field library", false),
    toggle("dim", s.dimWhenIdle, s.setDimWhenIdle, "Darker when you are away", "After a while without mouse or keys the room goes dim, the sky stays.", "dim idle screensaver dark night", dark),
    toggle("covers-above", s.coversAbove, s.setCoversAbove, "Covers above lists", "Above a list: what is playing, or else the list’s own songs. Press a cover to play it.", "carousel stage shelf header top banner", false, "Lists"),
  ]
}
