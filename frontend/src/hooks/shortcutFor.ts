/* Which shortcut a key press is. Characters and letters are read from `key`, so that they work on every layout. */
import { DEFAULT_KEYS, F_KEY, type Changeable, type ChangedKeys } from "@/lib/shortcuts"
import { useSettingsStore } from "@/stores/settingsStore"

type Press = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">

const WITH_CTRL: Record<string, Shortcut> = { "=": "zoom-in", "+": "zoom-in", "-": "zoom-out" }

/** also read by place, for layouts that type something else there, as long as the action has its usual key */
const BY_PLACE: Record<string, "volume-down" | "volume-up"> = { BracketLeft: "volume-down", BracketRight: "volume-up" }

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

export function shortcutFor(press: Press, changed: ChangedKeys = useSettingsStore.getState().shortcutKeys): Shortcut | null {
  const table = { ...DEFAULT_KEYS, ...changed }
  const owner = (key: string) => (Object.keys(table) as Changeable[]).find((action) => table[action] === key) ?? null
  // AltGr arrives from Windows as Ctrl with Alt, and types characters
  const altGr = press.ctrlKey && press.altKey
  if ((press.ctrlKey && !press.altKey) || press.metaKey) return withCtrl(press)
  if (press.key === "?") return "help"
  if (F_KEY.test(press.key)) return press.altKey || press.shiftKey ? null : owner(press.key)
  // letters come further down, where the place of the key counts too
  const character = press.key.length === 1 && !/[a-z]/i.test(press.key) ? owner(press.key.toLowerCase()) : null
  if (character) return character
  if (altGr) return null
  if (press.code === "ArrowLeft" || press.code === "ArrowRight") {
    if (press.altKey || press.shiftKey) return null
    return press.code === "ArrowLeft" ? "back" : "forward"
  }
  if (/^Digit[1-9]$/.test(press.code)) return { playlist: Number(press.code.slice(5)) - 1 }
  const letter = owner(letterOf(press))
  if (letter) return letter
  if (press.code === "Space") return "play"
  const placed = BY_PLACE[press.code]
  return placed && !changed[placed] ? placed : null
}
