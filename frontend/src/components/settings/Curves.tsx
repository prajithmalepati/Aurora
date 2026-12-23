/* The shapes a fade can have, each drawn: one is picked. */
import { CURVES, fadeAt } from "@/lib/fadeCurves"
import type { CrossfadeCurve } from "@/stores/settingsStore"

const line = (values: number[]) => values.map((v, i) => `${i ? "L" : "M"}${(i / (values.length - 1)) * 80} ${36 - v * 32}`).join("")
const POINTS = Array.from({ length: 41 }, (_, i) => i / 40)

export function Curves({ name, value, onChange }: { name: string; value: CrossfadeCurve; onChange: (curve: CrossfadeCurve) => void }) {
  return (
    <div role="radiogroup" aria-label="Shape of the fade" className="curves">
      {CURVES.map((curve) => (
        <label key={curve.value}>
          <input type="radio" name={name} checked={value === curve.value} onChange={() => onChange(curve.value)} />
          <svg viewBox="0 0 80 40" aria-hidden="true">
            <path d={line(POINTS.map((t) => fadeAt(curve.value, t)[0]))} />
            <path d={line(POINTS.map((t) => fadeAt(curve.value, t)[1]))} />
          </svg>
          <span>{curve.name}</span>
        </label>
      ))}
    </div>
  )
}
