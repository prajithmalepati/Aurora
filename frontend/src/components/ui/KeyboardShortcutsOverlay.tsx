import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { MOD, shortcutCategories } from "@/lib/shortcuts"
import { useSettingsStore } from "@/stores/settingsStore"

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd
      className="inline-flex items-center justify-center rounded-md px-2 py-0.5 text-[13px] font-mono font-medium leading-relaxed"
      style={{
        background: "var(--fill-soft)",
        boxShadow: "inset 0 -1px 0 var(--hair), 0 1px 0 var(--hair)",
        color: "var(--text-2)",
        minWidth: "1.6em",
      }}
    >
      {children}
    </kbd>
  )
}

export function KeyboardShortcutsOverlay({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const changed = useSettingsStore((s) => s.shortcutKeys)
  const categories = shortcutCategories(MOD, changed)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-lg max-h-[80vh] overflow-y-auto"
        showCloseButton
      >
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-5">
          {categories.map((cat) => (
            <div key={cat.name}>
              <h3
                className="text-[13px] font-semibold mb-2.5"
                style={{ color: "var(--text-3)" }}
              >
                {cat.name}
              </h3>

              <div className="flex flex-col gap-2">
                {cat.shortcuts.map((entry) => (
                  <div
                    key={entry.id ?? entry.keys}
                    className="flex items-center justify-between"
                  >
                    <span
                      className="text-[13px]"
                      style={{ color: "var(--text-2)" }}
                    >
                      {entry.action}
                    </span>
                    <span className="flex items-center gap-1">
                      {entry.keys.split(" + ").map((part, i) => (
                        <span key={i} className="flex items-center gap-1">
                          <Kbd>{part}</Kbd>
                          {i < entry.keys.split(" + ").length - 1 && (
                            <span className="text-[13px] text-[var(--text-3)]">
                              +
                            </span>
                          )}
                        </span>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div
          className="mt-2 pt-3 border-t text-[13px] text-center"
          style={{
            borderColor: "var(--hair)",
            color: "var(--text-3)",
          }}
        >
          Press <Kbd>?</Kbd> any time to open this overlay
        </div>
      </DialogContent>
    </Dialog>
  )
}
