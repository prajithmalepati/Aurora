import type { KeptStatus } from "@/stores/keptStore"
import { useKept } from "@/stores/keptStore"
import { keptWords, limitOf, LIMITS } from "./words"

export function KeptLine({ status }: { status: KeptStatus }) {
  const { text, warn } = keptWords(status)
  return <>{warn ? <>{text}. <span className="set-warn" role="status">{warn}</span></> : text}</>
}

export function KeptLimit({ status }: { status: KeptStatus }) {
  return (
    <select
      className="field !w-auto" aria-label="Most space for kept songs" value={limitOf(status.limit)}
      onChange={(e) => void useKept.getState().setLimit(e.target.value === "none" ? null : Number(e.target.value))}
    >
      {LIMITS.map((gb) => <option key={gb} value={gb}>Up to {gb} GB</option>)}
      <option value="none">No limit</option>
    </select>
  )
}
