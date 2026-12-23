/* A colour is picked, not typed. Radio buttons underneath, so the arrow keys work. */
import "./swatches.css"

const COLOURS: [string, string][] = [
  ["#5eead4", "Teal"], ["#86efac", "Mint"], ["#a78bfa", "Violet"], ["#7dd3fc", "Sky"],
  ["#fbbf24", "Amber"], ["#f87171", "Coral"], ["#f472b6", "Rose"], ["#c084fc", "Orchid"],
]

export function ColourSwatches({ value, onChange }: { value: string; onChange: (colour: string) => void }) {
  // a colour from before the swatches keeps its place among them
  const own = value && !COLOURS.some(([hex]) => hex === value.toLowerCase())
  const all: [string, string][] = [["", "No colour"], ...COLOURS, ...(own ? [[value, "The colour it has"] as [string, string]] : [])]
  return (
    <div role="radiogroup" aria-label="Colour" className="swatches">
      {all.map(([hex, name]) => (
        <label key={hex} title={name}>
          <input type="radio" name="colour" aria-label={name} checked={value.toLowerCase() === hex.toLowerCase()} onChange={() => onChange(hex)} />
          <span style={hex ? { background: hex } : undefined} data-none={hex ? undefined : ""} />
        </label>
      ))}
    </div>
  )
}
