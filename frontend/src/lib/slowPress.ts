/* A slow finger on a phone. After half a second Android calls a press a long one, and no click follows: the button lit up
   and did nothing. Where a long press has no meaning of its own, the button is pressed when the finger lets go, as the
   system's own buttons are. */

/** Further than this the finger was on its way somewhere. */
const SLACK = 10

const buttonOf = (at: EventTarget | null) => (at as Element | null)?.closest?.<HTMLElement>("button, a[href], [role=menuitem]") ?? null

export function pressSlowly(): () => void {
  const off = new AbortController()
  const on = { signal: off.signal }
  let held: { button: HTMLElement; x: number; y: number } | null = null
  // what has a menu of its own keeps this event to itself, and a button under it is not pressed
  window.addEventListener("contextmenu", (e) => {
    const button = buttonOf(e.target)
    held = button && { button, x: e.clientX, y: e.clientY }
  }, on)
  const drop = () => (held = null)
  window.addEventListener("pointerdown", drop, { ...on, capture: true })
  window.addEventListener("pointercancel", drop, { ...on, capture: true })
  window.addEventListener("pointerup", (e) => {
    const was = held
    held = null
    if (e.pointerType !== "touch" || !was || buttonOf(e.target) !== was.button) return
    if (Math.hypot(e.clientX - was.x, e.clientY - was.y) <= SLACK) was.button.click()
  }, { ...on, capture: true })
  return () => off.abort()
}
