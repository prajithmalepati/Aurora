import type { KeyboardEvent } from "react"

/** Enter and Space press a row that is not a button of its own; the buttons in it keep their keys. After a click Space
 *  plays or pauses, as everywhere: `useKeyboardShortcuts` asks for the same ring. */
export function onPressKeys(e: KeyboardEvent, press: () => void): void {
  if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return
  if (e.key === " " && !e.currentTarget.matches(":focus-visible")) return
  // Space would scroll the page
  e.preventDefault()
  press()
}
