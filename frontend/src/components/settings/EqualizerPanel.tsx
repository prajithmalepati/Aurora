/* Ten bands as standing sliders, and a few shapes to start from. */
import { BANDS, MAX_GAIN, PRESETS, sameGains } from "@/lib/equalizer"

const shown = (gain: number) => (gain > 0 ? `+${gain}` : gain < 0 ? `−${-gain}` : "0")
const pitch = (band: string) => (band.endsWith("k") ? `${band.slice(0, -1)} kilohertz` : `${band} hertz`)

export function EqualizerPanel({ gains, onChange }: { gains: readonly number[]; onChange: (gains: readonly number[]) => void }) {
  return (
    <div className="eq">
      <div className="set-marks" role="group" aria-label="Ready-made shapes">
        {PRESETS.map((preset) => (
          <button key={preset.name} type="button" aria-pressed={sameGains(gains, preset.gains)} onClick={() => onChange(preset.gains)}>{preset.name}</button>
        ))}
      </div>
      <div className="eq-bands">
        {BANDS.map((band, i) => {
          const at = ((gains[i] + MAX_GAIN) / (2 * MAX_GAIN)) * 100
          return (
            <div key={band} className="eq-band">
              <output>{shown(gains[i])}</output>
              <input
                type="range" className="range" min={-MAX_GAIN} max={MAX_GAIN} step={0.5} value={gains[i]}
                aria-label={pitch(band)} aria-orientation="vertical" aria-valuetext={`${shown(gains[i])} decibels`}
                style={{ ["--low" as string]: `${Math.min(at, 50)}%`, ["--high" as string]: `${Math.max(at, 50)}%` }}
                onChange={(e) => onChange(gains.map((gain, j) => (j === i ? Number(e.target.value) : gain)))}
              />
              <span aria-hidden="true">{band}</span>
            </div>
          )
        })}
      </div>
      <p className="set-line">Low notes on the left, high notes on the right. Raising a band makes the rest quieter, so that nothing distorts.</p>
    </div>
  )
}
