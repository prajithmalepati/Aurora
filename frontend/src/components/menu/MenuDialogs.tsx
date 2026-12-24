/* What an entry opens once the menu is gone: the questions before deleting, and the editors. */
import { SaveSmartPlaylistDialog } from "@/components/smart-playlists/SaveSmartPlaylistDialog"
import { EditSongDialog } from "@/components/songs/EditSongDialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { toast } from "@/lib/toast"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { useSongStore } from "@/stores/songStore"
import { useTagStore } from "@/stores/tagStore"
import { refresh } from "./actions"
import { useMenu, type MenuDialog } from "./store"

type Question = Exclude<MenuDialog, { kind: "edit-song" | "rename-smart" }>

const close = () => useMenu.setState({ dialog: null })

function wording(q: Question): { title: string; text: string } {
  switch (q.kind) {
    case "delete-songs":
      return {
        title: q.songs.length === 1 ? `Delete "${q.songs[0].title}"?` : `Delete ${q.songs.length} songs?`,
        text: `${q.songs.length === 1 ? "The song leaves" : "The songs leave"} your library, playlists and tags. Files on disk are not touched. This cannot be undone.`,
      }
    case "delete-playlist":
      return { title: `Delete playlist "${q.name}"?`, text: "Its songs stay in your library. This cannot be undone." }
    case "delete-smart":
      return { title: `Delete smart playlist "${q.sp.name}"?`, text: "Its songs stay in your library. This cannot be undone." }
    case "delete-tag":
      return {
        title: `Delete tag "${q.name}"?`,
        text: `It is taken off ${q.count} song${q.count === 1 ? "" : "s"}. The songs stay. This cannot be undone.`,
      }
  }
}

async function answer(q: Question) {
  switch (q.kind) {
    case "delete-songs": {
      let deleted = 0
      for (const song of q.songs) {
        try {
          await useSongStore.getState().deleteSong(song.id, { quiet: q.songs.length > 1 })
          deleted++
        } catch {
          toast.error(`Failed to delete "${song.title}"`)
        }
      }
      if (deleted > 1) toast.success(`${deleted} songs deleted`)
      q.done?.()
      break
    }
    case "delete-playlist": {
      await usePlaylistStore.getState().deletePlaylist(q.id)
      const view = useSongStore.getState().view
      if (view.kind === "playlist" && view.playlistId === q.id) useSongStore.getState().setView({ kind: "all-songs" })
      break
    }
    case "delete-smart":
      await useSmartPlaylistStore.getState().deleteSmartPlaylist(q.sp.id)
      toast.success(`"${q.sp.name}" deleted`)
      break
    case "delete-tag":
      await useTagStore.getState().deleteTag(q.id)
      break
  }
  await refresh()
}

export function MenuDialogs() {
  const dialog = useMenu((s) => s.dialog)
  const question = dialog && dialog.kind !== "edit-song" && dialog.kind !== "rename-smart" ? dialog : null
  return (
    <>
      {question && (
        <AlertDialog open onOpenChange={(open) => !open && close()}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="sec-title">{wording(question).title}</AlertDialogTitle>
              <AlertDialogDescription>{wording(question).text}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  close()
                  // the stores say why it failed
                  void answer(question).catch(() => {})
                }}
              >
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {dialog?.kind === "edit-song" && (
        <EditSongDialog
          key={dialog.song.id}
          song={dialog.song}
          open
          onOpenChange={(open) => {
            if (open) return
            close()
            void refresh()
          }}
        />
      )}
      <SaveSmartPlaylistDialog
        open={dialog?.kind === "rename-smart"}
        onOpenChange={(open) => {
          if (open) return
          close()
          useSmartPlaylistStore.getState().cancelEditing()
        }}
        query=""
      />
    </>
  )
}
