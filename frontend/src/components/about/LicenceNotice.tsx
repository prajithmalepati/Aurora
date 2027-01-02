/* The notice the GPL asks every changed version to keep (section 5d). */
import { useState } from "react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { OutLink } from "@/components/ui/OutLink"
import { OUTSIDE } from "@/lib/outside"
import { readLicences } from "./readLicences"

const TITLE = "Licenses of the parts Aurora uses"
const LINK = "w-fit cursor-pointer text-[13px] font-medium"
const lit = { color: "var(--night-lit)" }

export function LicenceNotice() {
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<string | null>(null)

  const show = async () => {
    setOpen(true)
    try {
      setList(await readLicences())
    } catch {
      setList(`This build has no list. It is made when an installer is built: see ${OUTSIDE.aurora}`)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[13px]" style={{ color: "var(--text-2)" }}>
        Aurora © 2026 Prajith Malepati. Free software under the GNU GPL, version 3 or later. No warranty.
      </p>
      <OutLink to="aurora" className={LINK} style={lit}>
        Source code
      </OutLink>
      <button type="button" onClick={show} className={`${LINK} border-0 bg-transparent p-0`} style={lit}>
        {TITLE}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogTitle>{TITLE}</DialogTitle>
          <pre
            tabIndex={0}
            className="max-h-[65vh] overflow-auto whitespace-pre-wrap break-words text-[12px] font-mono select-text"
            style={{ color: "var(--text-2)" }}
          >
            {list ?? "Loading…"}
          </pre>
        </DialogContent>
      </Dialog>
    </div>
  )
}
