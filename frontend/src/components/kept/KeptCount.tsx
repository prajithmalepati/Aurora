import { ArrowDownToLine } from "lucide-react"
import { keptList, useKept, type Which } from "@/stores/keptStore"
import { listWords } from "./words"
import { device } from "@/lib/android"
import "./kept.css"

/** "12 of 24 kept" in the head of a kept list, with a line that grows while they come. */
export function KeptCount({ of }: { of: Which }) {
  const { status, offer } = useKept()
  const list = keptList(status, offer, of)
  if (!status || !list) return null
  const words = listWords(list, status.stopped)
  return (
    <span className="count-more" title={words}>
      {" · "}
      {words}
      {list.kept < list.songs && !status.stopped && (
        <progress className="kept-bar" value={list.kept} max={list.songs} aria-label={`Songs kept on this ${device}`} />
      )}
    </span>
  )
}

/** Beside a list that is kept. */
export function KeptMark({ of }: { of: Which }) {
  const kept = useKept((s) => !!keptList(s.status, s.offer, of))
  return kept ? <ArrowDownToLine className="h-3 w-3 flex-none" strokeWidth={2} role="img" aria-label={`Kept on this ${device}`} /> : null
}
