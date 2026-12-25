import { useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Dropdown } from "@/components/ui/Dropdown"
import { Input } from "@/components/ui/input"
import type { Song } from "@/types"
import { errorMessage } from "@/lib/errorMessage"
import { sourceOf } from "@/lib/songSource"
import { formatLabel } from "@/lib/utils"
import { usePlaylistStore } from "@/stores/playlistStore"
import { saveDetails, forgetTyped, type Field, type Fields } from "./editDetails"

interface EditSongDialogProps {
  /** One song, or several that get the same words. */
  songs: Song[]
  onClose: () => void
}

const LABELS: Record<Field, string> = {
  title: "Title",
  artist: "Artist",
  album: "Album",
  album_artist: "Album artist",
  year: "Year",
  genre: "Genre",
  track_number: "Track",
  disc_number: "Disc",
}
const FIELDS = Object.keys(LABELS) as Field[]
/** What several songs can be given at once. */
const SHARED: Field[] = ["artist", "album", "album_artist", "year", "genre"]
const NUMBERS: Field[] = ["year", "track_number", "disc_number"]

const written = (song: Song, field: Field) => String(song[field] ?? "")

/** What the songs say in a field, or null where they differ. */
function common(songs: Song[], field: Field): string | null {
  const first = written(songs[0], field)
  return songs.every((s) => written(s, field) === first) ? first : null
}

export function EditSongDialog({ songs, onClose }: EditSongDialogProps) {
  const one = songs.length === 1 ? songs[0] : null
  const shown = one ? FIELDS : SHARED
  const [was] = useState(() => new Map(shown.map((f) => [f, common(songs, f)])))
  const [values, setValues] = useState(() => new Map(shown.map((f) => [f, was.get(f) ?? ""])))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const source = one ? sourceOf(one.source).kind : null
  const ofServer = source === "server"
  const hasOrigin = ofServer || (source === "file" && !!one?.file_path)

  /** Only what was typed: a field left as it was, or left "different", is not sent. */
  const typed = (): Fields | string => {
    const fields: Fields = {}
    for (const field of shown) {
      const value = values.get(field)!.trim()
      const old = was.get(field)
      if (old === null ? !value : value === old!.trim()) continue
      if (!value && (field === "title" || field === "artist")) return "Title and artist are required"
      if (value && NUMBERS.includes(field)) {
        if (!/^\d{1,4}$/.test(value) || Number(value) === 0) return "Year, track and disc are numbers from 1 to 9999"
        fields[field] = Number(value)
      } else fields[field] = value || null
    }
    return fields
  }

  const run = async (work: () => Promise<void>) => {
    setError(null)
    setBusy(true)
    try {
      await work()
      onClose()
    } catch (e) {
      setError(errorMessage(e) ?? "Could not save")
      setBusy(false)
    }
  }

  /** A click beside the dialog must not cost what was typed. */
  const changed = () => {
    const fields = typed()
    return typeof fields === "string" || Object.keys(fields).length > 0
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const fields = typed()
    if (typeof fields === "string") return setError(fields)
    if (!Object.keys(fields).length) return onClose()
    void run(() => saveDetails(songs.map((s) => s.id), fields))
  }

  return (
    <Dialog open onOpenChange={(open, { reason }) => !open && !(reason === "outside-press" && changed()) && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <form onSubmit={handleSubmit} noValidate>
          <DialogHeader>
            <DialogTitle>{one ? "Edit details" : `Edit details of ${songs.length} songs`}</DialogTitle>
            <DialogDescription>Changed in Aurora only. Your files stay as they are.</DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-x-3 gap-y-3 pt-4">
            {shown.map((field, i) => (
              <div key={field} className="grid gap-1.5 content-start">
                <label htmlFor={`edit-${field}`} className="dlg-label">
                  {LABELS[field]}
                </label>
                <Input
                  id={`edit-${field}`}
                  autoFocus={i === 0}
                  inputMode={NUMBERS.includes(field) ? "numeric" : undefined}
                  required={field === "title" || field === "artist" ? !!one : undefined}
                  value={values.get(field)}
                  placeholder={was.get(field) === null ? "Different in these songs" : undefined}
                  onChange={(e) => setValues((v) => new Map(v).set(field, e.target.value))}
                />
              </div>
            ))}
          </div>

          {one && <AddToPlaylist song={one} />}
          {one && <FileInfo song={one} />}

          {error && (
            <div role="alert" className="text-[var(--danger)] text-[13px] mt-3">
              {error}
            </div>
          )}

          <DialogFooter className="pt-5">
            {one?.edited && hasOrigin && (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                className="sm:mr-auto"
                onClick={() => void run(() => forgetTyped(one.id, ofServer))}
              >
                {ofServer ? "Use the server's details" : "Use the file's details"}
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function AddToPlaylist({ song }: { song: Song }) {
  const [chosen, setChosen] = useState("")
  const [adding, setAdding] = useState(false)
  const playlists = usePlaylistStore((state) => state.playlists)
  const addSongToPlaylist = usePlaylistStore((state) => state.addSongToPlaylist)

  const add = async () => {
    if (!chosen) return
    setAdding(true)
    try {
      await addSongToPlaylist(parseInt(chosen, 10), song.id)
      setChosen("")
    } catch {
      // toast already fired by store
    } finally {
      setAdding(false)
    }
  }

  return (
    <div className="border-t border-[var(--hair)] mt-4 pt-3 grid gap-2">
      <label htmlFor="edit-playlist" className="dlg-label">Add to playlist</label>
      <div className="flex gap-2">
        <Dropdown
          id="edit-playlist"
          value={chosen}
          onChange={setChosen}
          className="field flex-1 !w-auto min-w-0"
          options={[
            { value: "", label: "Select a playlist…" },
            ...playlists.map((p) => ({ value: String(p.id), label: `${p.emoji ? `${p.emoji} ` : ""}${p.name}`, typed: p.name })),
          ]}
        />
        <Button type="button" variant="ghost" disabled={!chosen || adding} onClick={add} className="shrink-0">
          Add
        </Button>
      </div>
    </div>
  )
}

function FileInfo({ song }: { song: Song }) {
  if (!(song.file_format || song.bitrate || song.sample_rate || song.file_size)) return null
  const facts: [string, string | false][] = [
    ["Format", !!song.file_format && formatLabel(song.file_format)],
    ["Bitrate", !!song.bitrate && `${song.bitrate} kbps`],
    ["Sample rate", !!song.sample_rate && `${(song.sample_rate / 1000).toFixed(1)} kHz`],
    ["Bit depth", !!song.bit_depth && `${song.bit_depth} bit`],
    ["Size", !!song.file_size && `${(song.file_size / (1024 * 1024)).toFixed(1)} MB`],
  ]
  return (
    <div className="border-t border-[var(--hair)] mt-3 pt-3 grid gap-1.5">
      <div className="dlg-label">File info</div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-[var(--text-2)]">
        {facts.map(([name, value]) => value && (
          <span key={name}>{name}: <span className="text-[var(--text)]">{value}</span></span>
        ))}
      </div>
    </div>
  )
}
