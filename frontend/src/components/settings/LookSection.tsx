import type { ReactNode } from "react"
import { LightShowControl } from "@/components/settings/LightShowControl"
import { SettingsCard } from "@/components/settings/SettingsCard"
import { BRIGHTNESS, useSettingsStore, type Pulse } from "@/stores/settingsStore"

const PULSES: [Pulse, string][] = [
  ["off", "Off"],
  ["soft", "Soft"],
  ["strong", "Strong"],
]

function Row({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <div className="px-5 py-4 flex items-center justify-between gap-4">
      <div>
        <p className="text-[14px] text-[var(--text)] font-medium">{title}</p>
        <p className="text-[13px] text-[var(--text-2)] mt-0.5">{text}</p>
      </div>
      {children}
    </div>
  )
}

function Switch({ label, on, set }: { label: string; on: boolean; set: (on: boolean) => void }) {
  return <button role="switch" aria-checked={on} aria-label={label} onClick={() => set(!on)} className="switch" />
}

/** What moves and glows behind the app, each part on its own. */
export function LookSection() {
  const s = useSettingsStore()
  const percent = ((s.auroraBrightness - BRIGHTNESS.min) / (BRIGHTNESS.max - BRIGHTNESS.min)) * 100

  return (
    <SettingsCard title="Look and motion" description="What moves and glows behind your music.">
      <div className="divide-y divide-[var(--hair)]">
        <Row title="Light show" text="Calm moves slowly. Off turns the light off.">
          <LightShowControl />
        </Row>
        <Row title="Pulse" text="A ring of light when a new song starts.">
          <div role="group" aria-label="Pulse" className="flex gap-1.5">
            {PULSES.map(([value, label]) => (
              <button key={value} onClick={() => s.setPulse(value)} aria-pressed={s.pulse === value} className="chip">
                {label}
              </button>
            ))}
          </div>
        </Row>
        <Row title="Covers move with the bass" text="A slight beat in the covers.">
          <Switch label="Covers move with the bass" on={s.coverBass} set={s.setCoverBass} />
        </Row>
        <Row title="Covers on the ground" text="The floor of covers on the song page.">
          <Switch label="Covers on the ground" on={s.floorCovers} set={s.setFloorCovers} />
        </Row>
        <Row title="Aurora brightness" text={`${s.auroraBrightness}%`}>
          <input
            type="range"
            min={BRIGHTNESS.min}
            max={BRIGHTNESS.max}
            step={5}
            value={s.auroraBrightness}
            onChange={(e) => s.setAuroraBrightness(Number(e.target.value))}
            className="range w-40 flex-none"
            style={{ ["--pct" as string]: `${percent}%` }}
            aria-label="Aurora brightness"
          />
        </Row>
        <Row title="Dim when nobody is there" text="The room darkens after a few seconds without the mouse or keys.">
          <Switch label="Dim when nobody is there" on={s.dimWhenIdle} set={s.setDimWhenIdle} />
        </Row>
      </div>
    </SettingsCard>
  )
}
