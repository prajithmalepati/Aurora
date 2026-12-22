import { useState } from "react"
import { useImportStore } from "@/stores/importStore"
import { ImportLine } from "./ImportLine"
import { ScanDialog } from "./ScanDialog"

export function ImportStatus() {
  const running = useImportStore((s) => s.running)
  const progress = useImportStore((s) => s.progress)
  const stop = useImportStore((s) => s.stop)
  const [open, setOpen] = useState(false)

  return (
    <>
      {running && (
        <ImportLine done={progress?.done ?? 0} total={progress?.total ?? 0} onOpen={() => setOpen(true)} onStop={stop} />
      )}
      <ScanDialog open={open} onOpenChange={setOpen} />
    </>
  )
}
