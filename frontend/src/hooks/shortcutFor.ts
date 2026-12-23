/* Which shortcut a key press is. Characters and letters are read from `key`, so that they work on every layout. */

type Press = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">

const WITH_CTRL: Record<string, Shortcut> = { "=": "zoom-in", "+": "zoom-in", "-": "zoom-out" }

const CHARACTERS: Record<string, Shortcut> = { "/": "find", "[": "volume-down", "]": "volume-up" }

const LETTERS: Record<string, Shortcut> = {
  f: "now-playing",
  m: "mute",
  n: "next",
  p: "previous",
  l: "shuffle",
  r: "repeat",
  s: "settings",
}

const BY_PLACE: Record<string, Shortcut> = { Space: "play", BracketLeft: "volume-down", BracketRight: "volume-up" }

export type Shortcut =
  | "help"
  | "find"
  | "fullscreen"
  | "zoom-in"
  | "zoom-out"
  | "zoom-reset"
  | "play"
  | "back"
  | "forward"
  | "now-playing"
  | "mute"
  | "next"
  | "previous"
  | "shuffle"
  | "repeat"
  | "settings"
  | "open-settings"
  | "volume-down"
  | "volume-up"
  | { playlist: number }

/** The letter typed; on a layout without Latin letters, the one a US keyboard has in that place. */
function letterOf({ key, code }: Press): string {
  if (/^[a-z]$/i.test(key)) return key.toLowerCase()
  return /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase() : ""
}

function withCtrl(press: Press): Shortcut | null {
  if (letterOf(press) === "f") return press.shiftKey ? "fullscreen" : "find"
  if (press.key === ",") return "open-settings"
  if (press.code === "Digit0") return "zoom-reset"
  return WITH_CTRL[press.key] ?? null
}

export function shortcutFor(press: Press): Shortcut | null {
  // AltGr arrives from Windows as Ctrl with Alt, and types characters
  const altGr = press.ctrlKey && press.altKey
  if ((press.ctrlKey && !press.altKey) || press.metaKey) return withCtrl(press)
  if (press.key === "?") return "help"
  if (CHARACTERS[press.key]) return CHARACTERS[press.key]
  if (altGr) return null
  if (press.code === "ArrowLeft" || press.code === "ArrowRight") {
    if (press.altKey || press.shiftKey) return null
    return press.code === "ArrowLeft" ? "back" : "forward"
  }
  if (/^Digit[1-9]$/.test(press.code)) return { playlist: Number(press.code.slice(5)) - 1 }
  return LETTERS[letterOf(press)] ?? BY_PLACE[press.code] ?? null
}
