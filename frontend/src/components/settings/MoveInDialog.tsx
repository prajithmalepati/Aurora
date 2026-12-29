/* What a link or Spotify's download holds, before anything is made of it. */
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { bringInLists, cutSaid, playlistsSaid, songsSaid, type Found, type FoundList } from "@/lib/moveIn"

const facts = ({ songs, here }: FoundList) => `${songsSaid(songs.length)}, ${here ? here.toLocaleString() : "none"} in your library`

export function MoveInDialog({ found: { service, lists }, onClose, onDone }: { found: Found; onClose: () => void; onDone: () => void }) {
  // by place: two lists may have one name
  const [ticked, setTicked] = useState(() => new Set(lists.keys()))
  const [done, setDone] = useState<number | null>(null)
  const only = lists.length === 1 ? lists[0] : null
  const flip = (at: number) =>
    setTicked((all) => {
      const next = new Set(all)
      if (!next.delete(at)) next.add(at)
      return next
    })
  const bringIn = async () => {
    setDone(0)
    await bringInLists(lists.filter((_, at) => ticked.has(at)), setDone)
    onDone()
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && done === null) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{only ? only.name : `${playlistsSaid(lists.length)} from ${service}`}</DialogTitle>
          <DialogDescription>
            {only && `${facts(only)}. `}Songs you do not have yet show as gray rows until they are in your library.
          </DialogDescription>
        </DialogHeader>
        {only?.cut && <p className="text-[13px] text-[var(--text-2)]">{cutSaid(service, only.cut)}</p>}
        {only?.name_taken && <p className="text-[13px] text-[var(--text-2)]">You have a playlist with this name. The new one gets a number.</p>}
        {!only && (
          <ul aria-label="Playlists" className="set-tags">
            <li>
              <label>
                <input
                  type="checkbox" checked={ticked.size === lists.length} disabled={done !== null}
                  onChange={() => setTicked(new Set(ticked.size === lists.length ? [] : lists.keys()))}
                />
                <span>All of them</span>
              </label>
            </li>
            {lists.map((list, at) => (
              <li key={at}>
                <label>
                  <input type="checkbox" checked={ticked.has(at)} disabled={done !== null} onChange={() => flip(at)} />
                  <span>{list.name}{list.name_taken && <small> (you have one with this name)</small>}</span>
                  <small>{facts(list)}</small>
                </label>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={done !== null}>Cancel</Button>
          <Button type="button" variant="primary" autoFocus={!!only} onClick={() => void bringIn()} disabled={done !== null || !ticked.size}>
            {done !== null ? (only ? "Bringing in…" : `${done} of ${ticked.size}…`)
              : only ? "Bring in this playlist"
              : ticked.size ? `Bring in ${playlistsSaid(ticked.size)}` : "Nothing ticked"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
