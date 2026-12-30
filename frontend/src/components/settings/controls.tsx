import type { ReactNode } from "react"

export function Switch({ on, onChange, label, busy }: { on: boolean; onChange: (on: boolean) => void; label: string; busy?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={busy} onClick={() => onChange(!on)} className="switch" />
}

/** One of a few. Radio buttons underneath, so the arrow keys work. */
export function Choice<T extends string>({ name, label, value, options, onChange }: {
  name: string
  label: string
  value: T
  options: readonly (readonly [T, string])[]
  onChange: (value: T) => void
}) {
  return (
    <div role="radiogroup" aria-label={label} className="set-choice">
      {options.map(([option, text]) => (
        <label key={option}>
          <input type="radio" name={name} checked={value === option} onChange={() => onChange(option)} />
          <span>{text}</span>
        </label>
      ))}
    </div>
  )
}

export function Slider({ label, value, min, max, step = 1, text, onChange }: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  text: string
  onChange: (value: number) => void
}) {
  return (
    <div className="set-slider">
      <input
        type="range" className="range" min={min} max={max} step={step} value={value} aria-label={label} aria-valuetext={text}
        style={{ ["--pct" as string]: `${((value - min) / (max - min)) * 100}%` }}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <output>{text}</output>
    </div>
  )
}

export function Action({ children, onClick, go, busy }: { children: ReactNode; onClick: () => void; go?: boolean; busy?: boolean }) {
  return (
    <button type="button" className={`${go ? "btn-go" : "btn-sec"} btn-sm`} onClick={onClick} disabled={busy}>
      {children}
    </button>
  )
}
