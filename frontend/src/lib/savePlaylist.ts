import { askServer, refusal } from "@/lib/api"
import { errorMessage } from "@/lib/errorMessage"
import { toast } from "@/lib/toast"

const ENDINGS = { m3u: ".m3u", m3u8: ".m3u8", json: ".aurora.json", missing: " - missing songs.csv" }

/** Saves a playlist as a file; `missing` is the list of its songs that are not in the library. False when that failed. */
export async function savePlaylist({ id, name }: { id: number; name: string }, format: keyof typeof ENDINGS): Promise<boolean> {
  try {
    const response = await askServer(`/playlists/${id}/export?format=${format}`)
    if (!response.ok) throw await refusal(response)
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
    toast.error(errorMessage(err) || "Export failed")
    return false
  }
}
