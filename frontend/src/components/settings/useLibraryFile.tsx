import { useRef, useState } from "react"
import { onAndroid } from "@/lib/android"
import { errorMessage } from "@/lib/errorMessage"
import { lookAtLibraryFile, openLibraryFile, saveLibraryFile, type Added } from "@/lib/libraryFile"
import { toast } from "@/lib/toast"
import { Action } from "./controls"
import { LibraryFileDialog } from "./LibraryFileDialog"
import type { Setting } from "./setting"

/** Everything made in Aurora as a file: saved, and brought in after a look at what it adds. */
export function useLibraryFile(): { settings: Setting[]; dialogs: React.ReactNode } {
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<{ doc: unknown; look: Added } | null>(null)
  const [busy, setBusy] = useState(false)

  const during = async (work: () => Promise<void>) => {
    setBusy(true)
    try {
      await work()
    } catch (e) {
      toast.error(e instanceof SyntaxError ? "This is not a library file of Aurora" : errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const save = () => void during(() => saveLibraryFile())
  const read = (chosen: File) =>
    void during(async () => {
      const doc: unknown = JSON.parse(await chosen.text())
      setFile({ doc, look: await lookAtLibraryFile(doc) })
    })
  const bring = () =>
    void during(async () => {
      await openLibraryFile(file?.doc)
      setFile(null)
      toast.success("It is in your library")
    })

  return {
    settings: [
      {
        id: "library-save", group: "folders", section: "Another device", name: "Save your library to a file",
        line: "Playlists, tags, play history and your own details, for another computer or phone, or to be safe. Your music files are not in it.",
        words: "export backup portable move transfer sync copy history new computer laptop",
        control: <Action busy={busy} onClick={save}>Save</Action>, press: save,
      },
      {
        id: "library-open", group: "folders", section: "Another device", name: "Bring in a library from a file",
        line: "One that was saved in Aurora on another device. You see what it adds before anything changes.",
        words: "import restore backup portable move transfer sync copy history new computer laptop phone",
        control: <Action busy={busy} onClick={() => input.current?.click()}>Choose a file</Action>, press: () => input.current?.click(),
      },
    ],
    dialogs: (
      <>
        {/* a phone greys out a file whose kind it does not know, as one that came through a chat */}
        <input
          ref={input} type="file" accept={onAndroid ? undefined : ".json,application/json"} className="hidden" aria-label="Library file"
          onChange={(e) => {
            const chosen = e.target.files?.[0]
            e.target.value = ""
            if (chosen) read(chosen)
          }}
        />
        <LibraryFileDialog look={file?.look ?? null} busy={busy} onBring={bring} onCancel={() => setFile(null)} />
      </>
    ),
  }
}
