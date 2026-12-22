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
          className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors duration-150 ${
            lightShow === value
              ? "bg-[var(--aurora-accent-interactive)]/15 text-[var(--aurora-accent-interactive)]"
              : "bg-white/[0.06] text-[var(--aurora-text-secondary)] hover:bg-white/[0.10] hover:text-[var(--aurora-text)]"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
