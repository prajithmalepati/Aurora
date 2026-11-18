import { useState } from "react"
import { Sparkles } from "lucide-react"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"

/** One-click creation of the four starter smart playlists (idempotent server side). */
export function StarterSmartPlaylistsButton({ className = "" }: { className?: string }) {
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
      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-[12px] text-[var(--aurora-text-secondary)] hover:text-[var(--aurora-text)] transition-colors duration-150 disabled:opacity-40 ${className}`}
      style={{ background: "var(--aurora-surface)", boxShadow: "inset 0 0 0 1px var(--aurora-rim)" }}
    >
      <Sparkles className="h-3.5 w-3.5" strokeWidth={1.5} />
      <span>Add starter smart playlists</span>
    </button>
  )
}
