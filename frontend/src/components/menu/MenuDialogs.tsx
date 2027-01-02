/* What an entry opens once the menu is gone: the questions before deleting, and the editors. */
import { SaveSmartPlaylistDialog } from "@/components/smart-playlists/SaveSmartPlaylistDialog"
import { LyricsDialog } from "@/components/lyrics/LyricsDialog"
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
import { refresh } from "@/stores/refresh"
import { useMenu } from "@/stores/menuStore"
import { wording, type Question } from "./wording"

const close = () => useMenu.setState({ dialog: null })

async function answer(q: Question) {
  switch (q.kind) {
    case "delete-songs": {
      let deleted = 0
      for (const song of q.songs) {
        try {
          await useSongStore.getState().deleteSong(song.id, { quiet: q.songs.length > 1 })
          deleted++
        } catch {
          // of a single one the store has said it
          if (q.songs.length > 1) toast.error(`Failed to delete "${song.title}"`)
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
  const question = dialog && dialog.kind !== "edit-song" && dialog.kind !== "lyrics" && dialog.kind !== "rename-smart" ? dialog : null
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
          songs={dialog.songs}
          onClose={() => {
            close()
            void refresh()
          }}
        />
      )}
      {dialog?.kind === "lyrics" && <LyricsDialog song={dialog.song} onClose={close} />}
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
