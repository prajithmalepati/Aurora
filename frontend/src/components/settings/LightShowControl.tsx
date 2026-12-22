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
          className={`px-2.5 py-1 rounded-md text-[13px] font-medium transition-colors duration-150 ${
            lightShow === value
              ? "bg-[var(--night-lit)]/15 text-[var(--night-lit)]"
              : "bg-white/[0.06] text-[var(--text-2)] hover:bg-white/[0.10] hover:text-[var(--text)]"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
