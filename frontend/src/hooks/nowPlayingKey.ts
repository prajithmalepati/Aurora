/* What a key press means for Now Playing. */
import { shortcutFor } from "./shortcutFor"

type Press = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "defaultPrevented">

interface Now {
  open: boolean
  hasSong: boolean
  /** a dialog or a side panel lies over it, and Escape is theirs */
  covered: boolean
}

/** Whether Now Playing should be open after this press, or null if the press is not about it. */
export function nowPlayingKey(press: Press, { open, hasSong, covered }: Now): boolean | null {
  if (press.key === "Escape") return open && !covered && !press.defaultPrevented ? false : null
  if (press.altKey || shortcutFor(press) !== "now-playing") return null
  return hasSong || open ? !open : null
}
