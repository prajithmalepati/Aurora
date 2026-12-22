import { useSettingsStore, type LightShow } from "@/stores/settingsStore"

const CHOICES: [LightShow, string][] = [
  ["full", "Full"],
  ["calm", "Calm"],
  ["off", "Off"],
]

export function LightShowControl() {
  const lightShow = useSettingsStore((s) => s.lightShow)
  const setLightShow = useSettingsStore((s) => s.setLightShow)
  return (
    <div role="group" aria-label="Light show" className="flex gap-1.5">
      {CHOICES.map(([value, label]) => (
        <button
          key={value}
          onClick={() => setLightShow(value)}
          aria-pressed={lightShow === value}
          className="chip"
        >
          {label}
        </button>
      ))}
    </div>
  )
}
