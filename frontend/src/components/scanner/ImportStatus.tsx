import { useImportStore } from "@/stores/importStore"
import { ImportLine } from "./ImportLine"

export function ImportStatus() {
  const running = useImportStore((s) => s.running)
  const progress = useImportStore((s) => s.progress)
  const stop = useImportStore((s) => s.stop)
  const openDialog = useImportStore((s) => s.openDialog)

  if (!running) return null
  return <ImportLine done={progress?.done ?? 0} total={progress?.total ?? 0} onOpen={() => openDialog()} onStop={stop} />
}
