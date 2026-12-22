/* What a key press means for Now Playing. */

type Press = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "defaultPrevented">

interface Now {
  open: boolean
  hasSong: boolean
  /** a dialog or a side panel lies over it, and Escape is theirs */
  covered: boolean
}

/** Whether Now Playing should be open after this press, or null if the press is not about it. */
export function nowPlayingKey(press: Press, { open, hasSong, covered }: Now): boolean | null {
  if (press.key === "Escape") return open && !covered && !press.defaultPrevented ? false : null
  if (press.code !== "KeyF" || press.ctrlKey || press.metaKey || press.altKey) return null
  return hasSong || open ? !open : null
}
