/* The keyboard shortcuts as the overview and About list them. `hooks/shortcutFor.ts` acts on them. */

export interface ShortcutEntry {
  /** parts of a combination are joined with " + " */
  keys: string
  action: string
}

export interface ShortcutCategory {
  name: string
  shortcuts: ShortcutEntry[]
}

export const MOD =
  typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl"

export function shortcutCategories(mod: string = MOD): ShortcutCategory[] {
  return [
    {
      name: "Playback",
      shortcuts: [
        { keys: "Space", action: "Play / Pause" },
        { keys: "←  →", action: "Seek 5s back / forward" },
        { keys: "N", action: "Next song" },
        { keys: "P", action: "Previous song" },
        { keys: "[", action: "Volume down 5%" },
        { keys: "]", action: "Volume up 5%" },
        { keys: "M", action: "Mute / Unmute" },
      ],
    },
    {
      name: "Queue",
      shortcuts: [
        { keys: "L", action: "Toggle shuffle" },
        { keys: "R", action: "Cycle repeat (off → all → one)" },
        { keys: "Alt + ←  →", action: "Move the focused cover in Now Playing" },
      ],
    },
    {
      name: "Navigation",
      shortcuts: [
        { keys: "/", action: "Search in Mix" },
        { keys: `${mod} + F`, action: "Search in Mix" },
        { keys: "1 — 9", action: "Quick switch to playlist" },
        { keys: "S", action: "Toggle settings" },
        { keys: `${mod} + ,`, action: "Search in settings" },
        { keys: "F", action: "Now Playing" },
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
