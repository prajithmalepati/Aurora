import { ChevronRight } from "lucide-react"
import { menuProps } from "@/components/menu/menuProps"
import type { Setting } from "./setting"

const INNER = "button, a, input, label, select, textarea, [role=switch], .set-below"

export function SettingRow({ setting }: { setting: Setting }) {
  const { id, name, line, control, press, reset, below, idle } = setting
  return (
    <div
      className="set-row"
      data-setting={id}
      data-press={press && !idle ? "" : undefined}
      data-idle={idle ? "" : undefined}
      {...menuProps(() => (reset ? { kind: "setting", changed: true, reset } : null))}
      onClick={idle || !press ? undefined : (e) => !(e.target as Element).closest(INNER) && press()}
    >
      <div className="set-text">
        {/* a row that opens something, and has no control of its own, is a button by its name */}
        {press && !control ? <button type="button" className="set-name" onClick={press}>{name}</button> : <p className="set-name">{name}</p>}
        {(idle || line) && <div className="set-line">{idle || line}</div>}
      </div>
      <div className="set-side" inert={!!idle}>
        {reset && (
          <button type="button" className="set-reset" onClick={reset} aria-label={`Reset ${name}`}>
            Reset
          </button>
        )}
        {control ?? (press && <ChevronRight className="h-4 w-4 text-[var(--text-3)]" strokeWidth={1.75} aria-hidden="true" />)}
      </div>
      {below && <div className="set-below" inert={!!idle}>{below}</div>}
    </div>
  )
}
