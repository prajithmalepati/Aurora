import { useEffect, useRef, useState } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { shortcutFor } from "@/hooks/shortcutFor"
import { DEFAULT_KEYS, MOD, capOf, keyName, shortcutCategories, type Changeable } from "@/lib/shortcuts"
import { useSettingsStore } from "@/stores/settingsStore"

/** `outlined`: a key that can be changed */
function Kbd({ children, outlined = false }: { children: React.ReactNode; outlined?: boolean }) {
  return (
    <kbd
      className="inline-flex items-center justify-center rounded-md px-2 py-0.5 text-[13px] font-mono font-medium leading-relaxed"
      style={{
        background: "var(--fill-soft)",
        boxShadow: outlined ? "inset 0 0 0 1px var(--text-3)" : "inset 0 -1px 0 var(--hair), 0 1px 0 var(--hair)",
        color: "var(--text-2)",
        minWidth: "1.6em",
      }}
    >
      {children}
    </kbd>
  )
}

function Combination({ keys }: { keys: string }) {
  return (
    <span className="flex items-center gap-1">
      {keys.split(" + ").map((part, i) => (
        <span key={i} className="flex items-center gap-1">
          {i > 0 && <span className="text-[13px] text-[var(--text-3)]">+</span>}
          <Kbd>{part}</Kbd>
        </span>
      ))}
    </span>
  )
}

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"])

/** what the line under a row says, and with which key the other shortcut could trade */
interface Note {
  row: Changeable
  text: string
  offer?: { other: Changeable; key: string }
}

const actionOf = (id: Changeable) =>
  shortcutCategories().flatMap((c) => c.shortcuts).find((s) => s.id === id)!.action

const capButton = (id: Changeable) => document.querySelector<HTMLElement>(`[data-change="${id}"]`)

function Shortcuts() {
  const changed = useSettingsStore((s) => s.shortcutKeys)
  const setKeys = useSettingsStore((s) => s.setShortcutKeys)
  const [waiting, setWaiting] = useState<Changeable | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  const [said, setSaid] = useState("")
  const table = { ...DEFAULT_KEYS, ...changed }
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!waiting) return
    const stay = () => {
      setWaiting(null)
      setSaid("")
    }
    const onKey = (e: KeyboardEvent) => {
      // a modifier alone may be on the way to a character
      if (MODIFIERS.has(e.key)) return
      // nothing else hears it: no shortcut acts, and Escape does not close the overview
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat) return
      // a button is pressed when Space comes up again
      if (e.key === " ") window.addEventListener("keyup", (up) => up.preventDefault(), { capture: true, once: true })
      stay()
      if (e.key === "Escape") return

      const keys = useSettingsStore.getState().shortcutKeys
      const now = { ...DEFAULT_KEYS, ...keys }
      const key = keyName(e)
      const owner = key ? shortcutFor({ key, code: e.code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }, keys) : null
      if (owner === waiting) return
      const other = typeof owner === "string" && Object.hasOwn(DEFAULT_KEYS, owner) ? (owner as Changeable) : null
      const refuse = (text: string, offer?: Note["offer"]) => {
        setNote({ row: waiting, text, offer })
        setSaid(text)
      }
      if (e.key === " ") return refuse("Space always plays and pauses.")
      if (!key) return refuse("That key is taken.")
      if (other) return refuse(`${capOf(key)} is ${actionOf(other)}.`, { other, key })
      setKeys({ ...now, [waiting]: key })
      setSaid(`${actionOf(waiting)} is now ${capOf(key)}.`)
    }
    const onClick = (e: MouseEvent) => {
      const target = e.target as Element
      stay()
      // beside the overview, the click only ends the waiting
      if (!target.closest('[data-slot="dialog-content"]')) e.stopPropagation()
    }
    window.addEventListener("keydown", onKey, true)
    window.addEventListener("click", onClick, true)
    return () => {
      window.removeEventListener("keydown", onKey, true)
      window.removeEventListener("click", onClick, true)
    }
  }, [waiting, setKeys])

  const wait = (id: Changeable, button: HTMLElement) => {
    // not every engine focuses a clicked button
    button.focus()
    setNote(null)
    setWaiting(id)
    setSaid("Press a key")
  }

  const swap = ({ row, offer }: Note) => {
    const { other, key } = offer!
    setKeys({ ...table, [row]: key, [other]: table[row] })
    setNote(null)
    setSaid(`${actionOf(row)} is now ${capOf(key)}. ${actionOf(other)} is now ${capOf(table[row])}.`)
    capButton(row)?.focus()
  }

  return (
    <div className="flex flex-col gap-5" ref={list}>
      {shortcutCategories(MOD, changed).map((cat) => (
        <div key={cat.name}>
          <h3
            className="text-[13px] font-semibold mb-2.5"
            style={{ color: "var(--text-3)" }}
          >
            {cat.name}
          </h3>

          <div className="flex flex-col gap-2">
            {cat.shortcuts.map((entry) => (
              <div key={entry.id ?? entry.keys}>
                <div className="flex items-center justify-between">
                  <span
                    className="text-[13px]"
                    style={{ color: "var(--text-2)" }}
                  >
                    {entry.action}
                  </span>
                  {entry.id ? (
                    <span className="flex items-center gap-1">
                      <button
                        type="button"
                        className="rounded-md cursor-pointer hover:brightness-150"
                        data-change={entry.id}
                        aria-label={`Change the key for ${entry.action}`}
                        aria-describedby={`key-of-${entry.id}`}
                        onClick={(e) => wait(entry.id!, e.currentTarget)}
                      >
                        <span id={`key-of-${entry.id}`} className="flex">
                          <Kbd outlined>{waiting === entry.id ? "Press a key" : entry.keys}</Kbd>
                        </span>
                      </button>
                      {entry.also && (
                        <>
                          <span className="text-[13px] text-[var(--text-3)]">or</span>
                          <Combination keys={entry.also} />
                        </>
                      )}
                    </span>
                  ) : (
                    <Combination keys={entry.keys} />
                  )}
                </div>
                {entry.id && note?.row === entry.id && (
                  <div className="flex items-center justify-end gap-2 mt-1 text-[13px]" style={{ color: "var(--text-3)" }}>
                    <span>{note.text}</span>
                    {note.offer && (
                      <button type="button" className="btn-quiet btn-sm" onClick={() => swap(note)}>
                        Use it here
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}

      <p className="sr-only" aria-live="polite">{said}</p>

      {Object.keys(changed).length > 0 && (
        <button
          type="button"
          className="btn-quiet btn-sm self-center"
          onClick={() => {
            setKeys({})
            setNote(null)
            setSaid("The usual keys are back.")
            list.current?.querySelector<HTMLElement>("[data-change]")?.focus()
          }}
        >
          Reset keys
        </button>
      )}
    </div>
  )
}

export function KeyboardShortcutsOverlay({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const popup = useRef<HTMLDivElement>(null)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={popup}
        // as before the keys were buttons: opening it rings none of them
        initialFocus={() => popup.current?.querySelector<HTMLElement>('[data-slot="dialog-close"]')}
        className="sm:max-w-lg max-h-[80vh] overflow-y-auto"
        showCloseButton
      >
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Click an outlined key to change it.</DialogDescription>
        </DialogHeader>

        <Shortcuts />

        <div
          className="mt-2 pt-3 border-t text-[13px] text-center"
          style={{
            borderColor: "var(--hair)",
            color: "var(--text-3)",
          }}
        >
          Press <Kbd>?</Kbd> any time to open this list
        </div>
      </DialogContent>
    </Dialog>
  )
}
