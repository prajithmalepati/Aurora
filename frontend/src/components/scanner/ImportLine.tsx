import { X } from "lucide-react"

interface ImportLineProps {
  done: number
  total: number
  onOpen: () => void
  onStop: () => void
}

/** The sidebar's word on a running import. */
export function ImportLine({ done, total, onOpen, onStop }: ImportLineProps) {
  return (
    <div className="flex items-center gap-1 px-3 pt-2">
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 flex-1 cursor-pointer truncate px-3 text-left text-[13px] tabular-nums text-[var(--text-2)] hover:text-[var(--text)]"
      >
        {total ? `Adding songs, ${done} of ${total}` : "Adding songs"}
      </button>
      <button
        type="button"
        onClick={onStop}
        className="btn-quiet btn-icon !h-7 !w-7"
        aria-label="Stop adding songs"
        title="Stop adding songs"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  )
}
