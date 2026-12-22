import { useState } from "react"
import { ListFilter } from "lucide-react"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"

/** One-click creation of the four starter smart playlists (idempotent server side). */
/** `compact` is the sidebar's: a button in the section head, so that an empty section takes no room. */
export function StarterSmartPlaylistsButton({ className = "", compact = false }: { className?: string; compact?: boolean }) {
  const [busy, setBusy] = useState(false)
  const fetchSmartPlaylists = useSmartPlaylistStore((s) => s.fetchSmartPlaylists)

  const add = async () => {
    setBusy(true)
    try {
      const res = await api.post<{ data: unknown[] }>("/smart-playlists/starter", {})
      await fetchSmartPlaylists()
      toast.success(
        res.data.length > 0
          ? `Added ${res.data.length} smart ${res.data.length === 1 ? "playlist" : "playlists"}`
          : "Starter smart playlists already exist",
      )
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not add smart playlists")
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      onClick={() => void add()}
      disabled={busy}
      aria-label="Add starter smart playlists"
      title="Add starter smart playlists"
      className={compact ? "btn-quiet btn-icon !h-7 !w-7" : `btn-sec btn-sm ${className}`}
    >
      {compact && <ListFilter className="h-4 w-4" strokeWidth={1.5} />}
      {!compact && <span>Add starter smart playlists</span>}
    </button>
  )
}
