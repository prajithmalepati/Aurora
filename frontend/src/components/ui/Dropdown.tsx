import { useState, type KeyboardEvent, type ReactNode } from "react"
import { Select } from "@base-ui/react/select"
import { ChevronDown } from "lucide-react"
import { cn } from "@/lib/utils"

export interface DropdownOption<V extends string> {
  value: V
  label: string
  /** What typing letters looks for, where the label begins with something else. */
  typed?: string
}

interface DropdownProps<V extends string> {
  options: DropdownOption<V>[]
  value: V
  onChange: (value: V) => void
  /** The accessible name, where no <label> points at `id`. */
  label?: string
  id?: string
  /** What stands in the closed control when the value is not among the options. */
  shown?: string
  /** What stands in it instead of the chosen option and the arrow; `label` is its tooltip then too. */
  face?: ReactNode
  /** The look of the closed control. */
  className?: string
  align?: "start" | "end"
  autoFocus?: boolean
}

/** A closed control leaves letters and digits to the app's shortcuts and does not change its value unseen. */
function leaveLetters(e: KeyboardEvent<HTMLElement> & { preventBaseUIHandler: () => void }) {
  if (e.key.length === 1 && e.key !== " " && e.currentTarget.getAttribute("aria-expanded") !== "true") e.preventBaseUIHandler()
}

/** The app's one dropdown: a button with the chosen option, and a list over everything else. */
export function Dropdown<V extends string>({
  options, value, onChange, label, id, shown, face, className, align = "start", autoFocus,
}: DropdownProps<V>) {
  const [open, setOpen] = useState(false)
  const chosen = options.find((o) => o.value === value)
  return (
    <Select.Root<V>
      modal={false}
      value={value}
      onValueChange={(next) => next !== null && onChange(next)}
      open={open}
      onOpenChange={(next, details) => {
        // on the backdrop the list waits for the click: gone at the press, the click would close the dialog under it
        if (details.reason === "outside-press" && (details.event.target as Element).matches(".dropdown-backdrop")) details.cancel()
        else setOpen(next)
      }}
    >
      <Select.Trigger
        id={id}
        aria-label={label}
        title={face ? label : undefined}
        autoFocus={autoFocus}
        onKeyDown={leaveLetters}
        className={cn("inline-flex cursor-pointer items-center gap-1.5 text-left", className)}
      >
        {face ?? (
          <>
            <span className="min-w-0 flex-1 truncate">{chosen?.label ?? shown ?? value}</span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden />
          </>
        )}
      </Select.Trigger>
      {/* not kept while closed: the album page leaves Escape to any list it finds */}
      {open && (
        <Select.Portal>
          <Select.Backdrop className="dropdown-backdrop" onClick={() => setOpen(false)} />
          <Select.Positioner
            alignItemWithTrigger={false}
            align={align}
            sideOffset={4}
            collisionPadding={8}
            className="z-[70]"
          >
            <Select.Popup
              aria-label={label}
              // Escape, arrows and letters are the list's: not the dialog's around it, not the app's shortcuts
              onKeyDown={(e) => e.stopPropagation()}
              className="menu max-h-[min(420px,var(--available-height))] min-w-[max(180px,var(--anchor-width))] max-w-[min(var(--available-width),max(320px,var(--anchor-width)))] overflow-y-auto overscroll-contain p-1.5 outline-none"
            >
              {options.map((o) => (
                <Select.Item
                  key={o.value}
                  value={o.value}
                  label={o.typed ?? o.label}
                  className="menu-item !min-h-[30px] !text-[13px]"
                  data-on={o.value === value || undefined}
                >
                  <span className="truncate">{o.label}</span>
                </Select.Item>
              ))}
            </Select.Popup>
          </Select.Positioner>
        </Select.Portal>
      )}
    </Select.Root>
  )
}
