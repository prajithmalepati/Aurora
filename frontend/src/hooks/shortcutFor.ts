/* Which shortcut a key press is. Characters are read from `key`, so that they work on every layout. */

type Press = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">

const WITH_CTRL: Record<string, Shortcut> = { k: "palette", "=": "zoom-in", "+": "zoom-in", "-": "zoom-out" }

const CHARACTERS: Record<string, Shortcut> = { "/": "find", "[": "volume-down", "]": "volume-up" }

const BY_PLACE: Record<string, Shortcut> = {
  Space: "play",
  KeyF: "now-playing",
  KeyM: "mute",
  KeyN: "next",
  KeyP: "previous",
  KeyL: "shuffle",
  KeyR: "repeat",
  KeyS: "settings",
  BracketLeft: "volume-down",
  BracketRight: "volume-up",
}

export type Shortcut =
  | "help"
  | "find"
  | "palette"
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
  | "volume-down"
  | "volume-up"
  | { playlist: number }

function withCtrl(press: Press): Shortcut | null {
  const key = press.key.toLowerCase()
  if (key === "f") return press.shiftKey ? "fullscreen" : "find"
  if (press.code === "Digit0") return "zoom-reset"
  if (key === "k" && press.shiftKey) return null
  return WITH_CTRL[key] ?? null
}

export function shortcutFor(press: Press): Shortcut | null {
  const meta = press.ctrlKey || press.metaKey
  if (press.key === "?" && !meta) return "help"
  const command = meta ? withCtrl(press) : null
  if (command) return command
  if (CHARACTERS[press.key]) return CHARACTERS[press.key]
  if (press.code === "ArrowLeft" || press.code === "ArrowRight") {
    if (meta || press.altKey || press.shiftKey) return null
    return press.code === "ArrowLeft" ? "back" : "forward"
  }
  if (/^Digit[1-9]$/.test(press.code)) return { playlist: Number(press.code.slice(5)) - 1 }
  return BY_PLACE[press.code] ?? null
}
