import { useSyncExternalStore } from "react"
import { LOOK_DEFAULTS, useLookDraft, type Pulse } from "@/stores/lookDraftStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { Choice, Slider, Switch } from "../controls"
import type { Setting } from "../setting"
import { SkyChoice } from "../SkyChoice"

const still = window.matchMedia?.("(prefers-reduced-motion: reduce)")
const useStill = () =>
  useSyncExternalStore((f) => (still?.addEventListener("change", f), () => still?.removeEventListener("change", f)), () => still?.matches ?? false)

export function useLook(): Setting[] {
  const { lightShow, setLightShow } = useSettingsStore()
  const look = useLookDraft()
  const calmSystem = useStill()
  const dark = lightShow === "off" && "There is no light while the light show is off."
  const calm = (lightShow !== "full" || calmSystem) && "Only while the light show is on Full."

  const toggle = (id: string, key: "coversMove" | "coversOnGround" | "dimAlone", name: string, line: string, words: string, idle: string | false): Setting => ({
    id, group: "look", section: "The song page", name, line, words, idle,
    control: <Switch label={name} on={look[key]} onChange={(on) => look.change({ [key]: on })} />,
    press: () => look.change({ [key]: !look[key] }),
    reset: look[key] === LOOK_DEFAULTS[key] ? undefined : () => look.change({ [key]: LOOK_DEFAULTS[key] }),
  })

  return [
    {
      id: "light-show", group: "look", section: "The sky", name: "Light show",
      line: calmSystem ? "Your computer asks for less motion, so the sky keeps calm." : "How the sky follows what you hear.",
      words: "aurora animation motion background visualizer visualiser full calm off dark still battery reduce",
      reset: lightShow === "full" ? undefined : () => setLightShow("full"),
      below: <SkyChoice />,
    },
    {
      id: "brightness", group: "look", section: "The sky", name: "Brightness of the sky", line: "Lists and titles stay readable at every step.", words: "aurora bright dark dim light intensity glow",
      idle: dark,
      control: <Slider label="Brightness of the sky" value={look.brightness} min={40} max={140} step={5} text={`${look.brightness}%`} onChange={(brightness) => look.change({ brightness })} />,
      reset: look.brightness === LOOK_DEFAULTS.brightness ? undefined : () => look.change({ brightness: LOOK_DEFAULTS.brightness }),
    },
    {
      id: "pulse", group: "look", section: "The song page", name: "Wave when a song starts", line: "Light runs over the covers once.", words: "pulse ring flash new song",
      idle: calm,
      control: <Choice<Pulse> name="pulse" label="Wave when a song starts" value={look.pulse} onChange={(pulse) => look.change({ pulse })} options={[["off", "Off"], ["soft", "Soft"], ["strong", "Strong"]]} />,
      reset: look.pulse === LOOK_DEFAULTS.pulse ? undefined : () => look.change({ pulse: LOOK_DEFAULTS.pulse }),
    },
    toggle("covers-move", "coversMove", "Covers move with the bass", "They lift a little with every beat.", "beat bounce animation motion", calm),
    toggle("covers-ground", "coversOnGround", "Covers on the ground", "Your library lies under the song that plays.", "floor carpet field library", false),
    toggle("dim", "dimAlone", "Darker when you are away", "After a while without mouse or keys the room goes dim, the sky stays.", "dim idle screensaver dark night", dark),
  ]
}
