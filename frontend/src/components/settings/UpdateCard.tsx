import { useUpdateStore } from "@/stores/updateStore"
import { Download, RefreshCw } from "lucide-react"

interface UpdateCardProps {
  embedded?: boolean
}

export function UpdateCard({ embedded }: UpdateCardProps) {
  const status = useUpdateStore((s) => s.status)
  const availableVersion = useUpdateStore((s) => s.availableVersion)
  const install = useUpdateStore((s) => s.install)

  if (status === "idle" || status === "error") return null

  if (embedded) {
    return (
      <div className="px-5 py-4 flex items-center gap-4 border-t border-[var(--hair)]">
        {/* Aurora icon */}
        <div
          className="w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0"
          style={{ background: "var(--fill)" }}
        >
          {status === "downloading" ? (
            <RefreshCw className="h-4 w-4" />
          ) : (
            <Download className="h-4 w-4" />
          )}
        </div>

        {/* Text */}
        <div className="flex-1 min-w-0">
          <p className="text-[14px] text-[var(--text)] font-medium">
            {status === "available" && `Aurora ${availableVersion} is ready`}
            {status === "downloading" && `Downloading Aurora ${availableVersion}…`}
            {status === "installed" && "Update installed"}
          </p>
          <p className="text-[13px] text-[var(--text-2)] mt-0.5">
            {status === "available" && "A new version is available."}
            {status === "downloading" && "Please wait…"}
            {status === "installed" && "Restart Aurora to finish."}
          </p>
        </div>

        {/* Action button */}
        {status === "available" && install && (
          <button
            onClick={() => install()}
            className="btn-go btn-sm"
          >
            Install
          </button>
        )}
      </div>
    )
  }

  return (
    <div
      className="card overflow-hidden mb-4"
    >
      <div className="px-5 py-4 flex items-center gap-4">
        {/* Aurora icon */}
        <div
          className="w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0"
          style={{ background: "var(--fill)" }}
        >
          {status === "downloading" ? (
            <RefreshCw className="h-4 w-4" />
          ) : (
            <Download className="h-4 w-4" />
          )}
        </div>

        {/* Text */}
        <div className="flex-1 min-w-0">
          <p className="text-[14px] text-[var(--text)] font-medium">
            {status === "available" && `Aurora ${availableVersion} is ready`}
            {status === "downloading" && `Downloading Aurora ${availableVersion}…`}
            {status === "installed" && "Update installed"}
          </p>
          <p className="text-[13px] text-[var(--text-2)] mt-0.5">
            {status === "available" && "A new version is available."}
            {status === "downloading" && "Please wait…"}
            {status === "installed" && "Restart Aurora to finish."}
          </p>
        </div>

        {/* Action button */}
        {status === "available" && install && (
          <button
            onClick={() => install()}
            className="btn-go btn-sm"
          >
            Install
          </button>
        )}
        {/* Restart: @tauri-apps/plugin-process not installed —
            no relaunch() available. Instructional copy only. */}
      </div>
    </div>
  )
}
