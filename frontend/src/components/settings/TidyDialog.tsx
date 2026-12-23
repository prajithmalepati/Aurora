/* Settings, "Tidy up tags": every tag with its songs, the ones that only repeat a genre ticked, and Undo. */
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import { libraryChanged } from "@/mix/stale"
import { useSongStore } from "@/stores/songStore"
import { useTagStore } from "@/stores/tagStore"
import type { ApiResponse } from "@/types"

export interface TidyTag {
  id: number
  name: string
  song_count: number
  repeats_genre: boolean
}

const tagsSaid = (n: number) => `${n.toLocaleString()} ${n === 1 ? "tag" : "tags"}`
const saying = (e: unknown, otherwise: string) => (e instanceof Error ? e.message : otherwise)

/** Everything that shows tags reads them again. */
function tagsChanged() {
  libraryChanged()
  void useTagStore.getState().fetchTags()
  void useSongStore.getState().refetchSongs()
}

/** Removes the tags, and offers to put them back with their songs. */
async function removeTags(ids: number[]): Promise<boolean> {
  try {
    const { data: removed } = await api.post<ApiResponse<unknown[]>>("/tags/remove", { ids })
    tagsChanged()
    const undo = () =>
      void api.post("/tags/restore", { tags: removed }).then(tagsChanged, (e) => toast.error(saying(e, "The tags could not be put back")))
    toast(`${tagsSaid(removed.length)} removed`, { duration: 15000, action: { label: "Undo", onClick: undo } })
    return true
  } catch (e) {
    toast.error(saying(e, "The tags could not be removed"))
    return false
  }
}

export function TidyDialog({ tags, onClose }: { tags: TidyTag[]; onClose: () => void }) {
  const [ticked, setTicked] = useState(() => new Set(tags.filter((t) => t.repeats_genre).map((t) => t.id)))
  const [removing, setRemoving] = useState(false)
  const flip = (id: number) =>
    setTicked((all) => {
      const next = new Set(all)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const remove = async () => {
    setRemoving(true)
    if (await removeTags([...ticked])) onClose()
    else setRemoving(false)
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !removing) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Tidy up tags</DialogTitle>
          <DialogDescription>
            {tags.length
              ? "Ticked are the tags that only repeat the genre of their songs. Your songs stay."
              : "You have no tags yet."}
          </DialogDescription>
        </DialogHeader>
        {tags.length > 0 && (
          <ul aria-label="Your tags" className="set-tags">
            {tags.map((t) => (
              <li key={t.id}>
                <label>
                  <input type="checkbox" checked={ticked.has(t.id)} disabled={removing} onChange={() => flip(t.id)} />
                  <span>{t.name}</span>
                  <small>{t.song_count.toLocaleString()} {t.song_count === 1 ? "song" : "songs"}</small>
                </label>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={removing}>
            {tags.length ? "Cancel" : "Close"}
          </Button>
          {tags.length > 0 && (
            <Button type="button" variant="primary" onClick={() => void remove()} disabled={removing || !ticked.size}>
              {ticked.size ? `Remove ${tagsSaid(ticked.size)}` : "Nothing ticked"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
