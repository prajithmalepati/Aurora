import { BASE_URL, getAuroraToken } from "@/lib/api"
import { toast } from "@/lib/toast"

const ENDINGS = { m3u: ".m3u", m3u8: ".m3u8", json: ".aurora.json", missing: " - missing songs.csv" }

/** Saves a playlist as a file; `missing` is the list of its songs that are not in the library. False when that failed. */
export async function savePlaylist({ id, name }: { id: number; name: string }, format: keyof typeof ENDINGS): Promise<boolean> {
  try {
    const response = await fetch(`${BASE_URL()}/playlists/${id}/export?format=${format}`, { headers: { "X-Aurora-Token": getAuroraToken() ?? "" } })
    if (!response.ok) {
      const err = await response.json().catch(() => ({ detail: "Export failed" }))
      throw new Error(err.detail || "Export failed")
    }
    const url = URL.createObjectURL(await response.blob())
    const a = document.createElement("a")
    a.href = url
    a.download = `${name.replace(/[\\/*?:"<>|]/g, "_")}${ENDINGS[format]}`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    return true
  } catch (err: unknown) {
    toast.error(err instanceof Error ? err.message : "Export failed")
    return false
  }
}
