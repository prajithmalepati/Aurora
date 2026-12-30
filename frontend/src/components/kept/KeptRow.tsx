import { Dropdown } from "@/components/ui/Dropdown"
import type { KeptStatus } from "@/stores/keptStore"
import { keptWords, limitOf, LIMITS } from "./words"

export function KeptLine({ status }: { status: KeptStatus }) {
  const { text, warn } = keptWords(status)
  return <>{warn ? <>{text}. <span className="set-warn" role="status">{warn}</span></> : text}</>
}

const OPTIONS = [...LIMITS.map((gb) => ({ value: String(gb), label: `Up to ${gb} GB` })), { value: "none", label: "No limit" }]

export function KeptLimit({ limit, onChange }: { limit: number | null; onChange: (gb: number | null) => void }) {
  return (
    <Dropdown
      className="field !w-[180px]" label="Most space for kept songs" value={limitOf(limit)} options={OPTIONS}
      onChange={(value) => onChange(value === "none" ? null : Number(value))}
    />
  )
}
