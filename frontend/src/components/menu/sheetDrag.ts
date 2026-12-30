/* The menu of a phone follows the finger that pulls it down by its top, and closes where the pull was going to. */
import type { PointerEvent as ReactPointerEvent } from "react"
import { closeMenu } from "@/stores/menuStore"

/** how far a flick still carries, in ms at the speed the finger left with */
const CARRY = 180
const BACK_MS = 260
const AWAY_MS = 180
/** a finger that moves less than this is pressing */
const SLACK = 6

export function sheetDrag(event: ReactPointerEvent<HTMLElement>): void {
  const top = event.currentTarget
  const sheet = top.closest<HTMLElement>(".app-menu")
  if (!event.isPrimary || !sheet) return
  const from = event.clientY
  let at = 0
  let taken = false
  let seen = [{ y: from, t: event.timeStamp }]

  const move = (e: PointerEvent) => {
    const way = e.clientY - from
    if (!taken && Math.abs(way) < SLACK) return
    if (!taken) {
      taken = true
      top.setPointerCapture(e.pointerId)
      sheet.style.transition = "none"
    }
    // it gives a little upwards, and no more
    at = way > 0 ? way : way / (1 - way / 24)
    seen = [...seen.filter((s) => e.timeStamp - s.t < 80), { y: e.clientY, t: e.timeStamp }]
    sheet.style.transform = `translateY(${at}px)`
  }
  const settle = (e: PointerEvent) => {
    for (const [name, on] of events) top.removeEventListener(name, on)
    if (!taken) return
    const speed = (e.clientY - seen[0].y) / Math.max(1, e.timeStamp - seen[0].t)
    const away = e.type === "pointerup" && at + speed * CARRY > sheet.offsetHeight * 0.4
    const ms = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : away ? AWAY_MS : BACK_MS
    sheet.style.transition = `transform ${ms}ms cubic-bezier(0.23, 1, 0.32, 1)`
    sheet.style.transform = away ? "translateY(calc(100% + 24px))" : ""
    if (away) setTimeout(closeMenu, ms)
  }
  const events = [["pointermove", move], ["pointerup", settle], ["pointercancel", settle]] as const
  for (const [name, on] of events) top.addEventListener(name, on)
}
