import { Dropdown } from "@/components/ui/Dropdown"
import type { KeptStatus } from "@/stores/keptStore"
import { useKept } from "@/stores/keptStore"
import { keptWords, limitOf, LIMITS } from "./words"

export function KeptLine({ status }: { status: KeptStatus }) {
  const { text, warn } = keptWords(status)
  return <>{warn ? <>{text}. <span className="set-warn" role="status">{warn}</span></> : text}</>
}

const OPTIONS = [...LIMITS.map((gb) => ({ value: String(gb), label: `Up to ${gb} GB` })), { value: "none", label: "No limit" }]

export function KeptLimit({ status }: { status: KeptStatus }) {
  return (
    <Dropdown
      className="field !w-[168px]" label="Most space for kept songs" value={limitOf(status.limit)} options={OPTIONS}
      onChange={(value) => void useKept.getState().setLimit(value === "none" ? null : Number(value))}
    />
  )
}
