/* The keyboard shortcuts as the overview lists them. `hooks/shortcutFor.ts` acts on them. */

/** The shortcuts whose key can be changed, with their usual keys. */
export const DEFAULT_KEYS = {
  next: "n",
  previous: "p",
  "volume-down": "[",
  "volume-up": "]",
  mute: "m",
  shuffle: "l",
  repeat: "r",
  find: "/",
  settings: "s",
  "now-playing": "f",
}

export type Changeable = keyof typeof DEFAULT_KEYS
export type Keys = typeof DEFAULT_KEYS
/** only what differs from the usual keys */
export type ChangedKeys = Partial<Keys>

export const F_KEY = /^F([1-9]|1[0-2])$/

/** A saved table as far as it can be used: one key each, or else the usual keys. */
export function toKeys(value: unknown): ChangedKeys {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  const changed: ChangedKeys = {}
  for (const [action, key] of Object.entries(value)) {
    if (!Object.hasOwn(DEFAULT_KEYS, action) || key === DEFAULT_KEYS[action as Changeable]) continue
    if (typeof key !== "string" || !(F_KEY.test(key) || (key.length === 1 && !/[\s?\d]/.test(key) && key === key.toLowerCase()))) return {}
    changed[action as Changeable] = key
  }
  const all = Object.values({ ...DEFAULT_KEYS, ...changed })
  return new Set(all).size === all.length ? changed : {}
}

/** A key as its cap shows it. */
export const capOf = (key: string) => (/^[a-z]$/.test(key) ? key.toUpperCase() : key)

export interface ShortcutEntry {
  /** set where the key can be changed */
  id?: Changeable
  /** parts of a combination are joined with " + " */
  keys: string
  /** a second way that stays as it is */
  also?: string
  action: string
}

export interface ShortcutCategory {
  name: string
  shortcuts: ShortcutEntry[]
}

export const MOD =
  typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl"

export function shortcutCategories(mod: string = MOD, changed: ChangedKeys = {}): ShortcutCategory[] {
  const table = { ...DEFAULT_KEYS, ...changed }
  const row = (id: Changeable, action: string) => ({ id, keys: capOf(table[id]), action })
  return [
    {
      name: "Playback",
      shortcuts: [
        { keys: "Space", action: "Play / Pause" },
        { keys: "←  →", action: "Seek 5s back / forward" },
        row("next", "Next song"),
        row("previous", "Previous song"),
        row("volume-down", "Volume down 5%"),
        row("volume-up", "Volume up 5%"),
        row("mute", "Mute / Unmute"),
      ],
    },
    {
      name: "Queue",
      shortcuts: [
        row("shuffle", "Toggle shuffle"),
        row("repeat", "Cycle repeat (off → all → one)"),
        { keys: "Alt + ←  →", action: "Move the focused cover in Now Playing" },
      ],
    },
    {
      name: "Navigation",
      shortcuts: [
        { ...row("find", "Search in Mix"), also: `${mod} + F` },
        { keys: "1 — 9", action: "Quick switch to playlist" },
        row("settings", "Toggle settings"),
        { keys: `${mod} + ,`, action: "Search in settings" },
        row("now-playing", "Now Playing"),
      ],
    },
    {
      name: "General",
      shortcuts: [
        { keys: "?", action: "Show keyboard shortcuts" },
        { keys: "Esc", action: "Close panel, dialog or Now Playing / leave a field" },
        { keys: `${mod} + Shift + F`, action: "Toggle fullscreen" },
        { keys: `${mod} + +`, action: "Make everything bigger" },
        { keys: `${mod} + −`, action: "Make everything smaller" },
        { keys: `${mod} + 0`, action: "Back to the usual size" },
      ],
    },
  ]
}

type Pressed = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey"> &
  Partial<Pick<KeyboardEvent, "getModifierState">>

/** What a press would be saved as, or null if that key cannot be given to a shortcut. */
export function keyName(press: Pressed): string | null {
  const { key, code, ctrlKey, altKey, shiftKey } = press
  // AltGr arrives from Windows as Ctrl with Alt, from Linux as a state of its own
  const altGr = (ctrlKey && altKey) || press.getModifierState?.("AltGraph") === true
  if (press.metaKey || (!altGr && (ctrlKey || altKey))) return null
  if (F_KEY.test(key)) return altKey || shiftKey ? null : key
  if (key.length !== 1 || /[\s?\d]/.test(key)) return null
  // the playlist keys, also where the layout types something else there
  if (/^Digit\d$/.test(code) && !shiftKey && !altGr) return null
  // on a layout without Latin letters, the one a US keyboard has in that place
  if (!/[a-z]/i.test(key) && /\p{L}/u.test(key) && /^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase()
  return key.toLowerCase()
}
