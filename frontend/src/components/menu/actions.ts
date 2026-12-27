/* What the menu's entries do. */
import { makeFolderPlaylists } from "@/components/folders/makePlaylists"
import { api } from "@/lib/api"
import { errorMessage } from "@/lib/errorMessage"
import { savePlaylist } from "@/lib/savePlaylist"
import { toast } from "@/lib/toast"
import { emptyState, setPick } from "@/mix/model"
import { newLoad } from "@/mix/play"
import { showCovers } from "@/mix/showCovers"
import { useMix } from "@/mix/store"
import { useDiscoverStore } from "@/stores/discoverStore"
import { useFilterStore } from "@/stores/filterStore"
import { useKept } from "@/stores/keptStore"
import { isPlayable, usePlayerStore } from "@/stores/playerStore"
import { showInList } from "@/stores/revealStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { useSongStore } from "@/stores/songStore"
import { useTagStore } from "@/stores/tagStore"
import type { ApiResponse, PlaylistDetail, Song } from "@/types"
import { folderOf } from "./folderOf"
import { closeMenu, useMenu } from "./store"
import { byIds } from "./targets"
import type { ItemId, Target } from "./types"

type MusicTarget = Exclude<Target, { kind: "setting" }>

const songs = (n: number) => `${n} song${n === 1 ? "" : "s"}`

/** After a change: read again what is on screen, where it stands. */
export async function refresh(): Promise<void> {
  const playlists = usePlaylistStore.getState()
  const open = playlists.activePlaylist?.id
  await Promise.all([
    useSongStore.getState().takeInNewSongs(),
    useTagStore.getState().fetchTags(),
    playlists.fetchPlaylists(),
    // quietly: fetchPlaylistDetail would swap the list for placeholders
    open === undefined
      ? null
      : api.get<ApiResponse<PlaylistDetail>>(`/playlists/${open}`).then(
          (res) => {
            if (usePlaylistStore.getState().activePlaylist?.id === open) {
              usePlaylistStore.setState({ activePlaylist: res.data })
            }
          },
          () => {},
        ),
  ])
  useMenu.setState((s) => ({ revision: s.revision + 1 }))
  if (useFilterStore.getState().query.trim()) void useFilterStore.getState().executeFilter()
}

async function playable(t: MusicTarget): Promise<Song[] | null> {
  const list = (t.music.known ?? (await t.music.load())).filter(isPlayable)
  if (list.length) return list
  toast.error("No playable files")
  return null
}

async function play(t: MusicTarget) {
  if (t.kind === "queue") return usePlayerStore.getState().jumpTo(t.index)
  if ((t.kind === "songs" || t.kind === "album") && t.play) return t.play()
  const load = newLoad()
  const list = await playable(t)
  if (list && !load.stale()) load.play(list[0], list, t.music.playlistId, t.music.from)
}

async function playNext(t: MusicTarget) {
  if (t.kind === "queue") {
    const { queueIndex, reorderQueue } = usePlayerStore.getState()
    reorderQueue(t.index, t.index < queueIndex ? queueIndex : queueIndex + 1)
    return
  }
  const list = await playable(t)
  if (!list) return
  usePlayerStore.getState().playNext(list)
  toast.success(list.length === 1 ? `"${list[0].title}" will play next` : `${list.length} songs queued next`)
}

async function addToQueue(t: MusicTarget) {
  const list = await playable(t)
  if (!list) return
  usePlayerStore.getState().addToQueue(list)
  toast.success(`${songs(list.length)} added to queue`)
}

/** What became of songs that were to go into a playlist. */
type AddedSongs = { added: number; already_there: number[]; not_found: number[] }

export async function addToPlaylist(t: MusicTarget, playlist: { id: number; name: string }): Promise<void> {
  const list = await t.music.load()
  let added = 0
  let reason = ""
  if (list.length) {
    try {
      const { data } = await api.post<ApiResponse<AddedSongs>>(`/playlists/${playlist.id}/songs/batch`, {
        song_ids: list.map((song) => song.id),
      })
      added = data.added
      reason = [data.already_there.length && "Song already in playlist", data.not_found.length && "Song not found"]
        .filter(Boolean)
        .join(", ")
    } catch (e) {
      reason = errorMessage(e) ?? ""
    }
  }
  if (added === list.length) toast.success(`${songs(added)} added to "${playlist.name}"`)
  else if (added) toast.success(`${songs(added)} added to "${playlist.name}", ${list.length - added} not: ${reason}`)
  else toast.error(`Failed to add to "${playlist.name}": ${reason || "no songs"}`)
  if (t.kind === "songs") t.done?.()
  await refresh()
}

export async function newPlaylist(t: MusicTarget, name: string): Promise<void> {
  const id = await usePlaylistStore.getState().createPlaylist({ name })
  await addToPlaylist(t, { id, name })
}

/** Which songs got a tag they did not have, or lost it. */
type TagChange = { name: string; song_ids: number[] }

/** Give `list` the tag, or take it from them. Says which songs it now is on. */
export async function setTag(list: Song[], name: string, on: boolean): Promise<Song[]> {
  const change = list.filter((s) => s.tags.includes(name) !== on)
  if (!change.length) return list
  let tagId: number | undefined
  if (!on) {
    tagId = useTagStore.getState().tags.find((t) => t.name === name)?.id
    if (tagId === undefined) return list
  }
  const song_ids = change.map((s) => s.id)
  try {
    const { data } = await (on
      ? api.post<ApiResponse<TagChange[]>>("/tags/songs", { song_ids, tag_names: [name] })
      : api.post<ApiResponse<TagChange[]>>("/tags/songs/remove", { song_ids, tag_ids: [tagId] }))
    const changed = new Set(data.flatMap((tag) => tag.song_ids)).size
    // a comma in the name made several of it
    const tags = `${data.length > 1 ? "Tags" : "Tag"} ${data.map((tag) => `"${tag.name}"`).join(", ")}`
    if (changed) toast.success(`${tags} ${on ? "added to" : "removed from"} ${songs(changed)}`)
  } catch {
    toast.error(on ? "Failed to add tag" : "Failed to remove tag")
  }
  const now = await byIds(list.map((s) => s.id))
  await refresh()
  return now
}

export function goToArtist(name: string) {
  const { change } = useMix.getState()
  change((s) => setPick({ ...emptyState(), arrange: s.arrange }, `artist:${name.toLowerCase()}`, 1))
  useMix.setState({ scroll: 0 })
  showCovers()
  useSongStore.getState().setView({ kind: "filter" })
}

function editInMix(t: Extract<Target, { kind: "smart" }>) {
  const filter = useFilterStore.getState()
  filter.setQuery(t.sp.query)
  filter.setIsQuickTagView(false)
  useSmartPlaylistStore.getState().beginEditing(t.sp)
  filter.setTyping(true)
  useSongStore.getState().setView({ kind: "filter" })
}

async function edit(t: MusicTarget) {
  if (t.kind === "playlist") {
    useMenu.setState({ visit: { editPlaylist: t.id } })
    useSongStore.getState().setView({ kind: "playlist", playlistId: t.id })
    return
  }
  // asked again: the copy at hand may be old, or hold less than the dialog shows
  const list = await byIds((await t.music.load()).map((song) => song.id))
  if (list.length) useMenu.setState({ dialog: { kind: "edit-song", songs: list } })
}

async function remove(t: MusicTarget) {
  if (t.kind === "playlist") useMenu.setState({ dialog: { kind: "delete-playlist", id: t.id, name: t.name } })
  else if (t.kind === "smart") useMenu.setState({ dialog: { kind: "delete-smart", sp: t.sp } })
  else if (t.kind === "tag") {
    const tag = useTagStore.getState().tags.find((x) => x.name === t.name)
    if (tag) useMenu.setState({ dialog: { kind: "delete-tag", id: tag.id, name: tag.name, count: tag.song_count } })
  } else {
    const list = await t.music.load()
    const done = t.kind === "songs" ? t.done : undefined
    useMenu.setState({ dialog: { kind: "delete-songs", songs: list, done } })
  }
}

function keep(t: MusicTarget, on: boolean) {
  if (t.kind !== "playlist" && t.kind !== "album") return
  const which = t.kind === "playlist" ? { playlist: t.id } : { album: t.name, artist: t.albumBy }
  return useKept.getState()[on ? "keep" : "stop"](which, t.name)
}

async function perform(id: ItemId, t: MusicTarget): Promise<void> {
  switch (id) {
    case "play":
      return play(t)
    case "next":
      return playNext(t)
    case "queue":
      return addToQueue(t)
    case "addToLibrary":
      for (const song of await t.music.load()) await useDiscoverStore.getState().addToLibrary(song)
      return
    case "album":
      if ("album" in t && t.album) {
        useMenu.setState({ visit: { album: t.album, by: t.albumBy } })
        useSongStore.getState().setView({ kind: "albums" })
      }
      return
    case "artist":
      if (t.kind === "artist") goToArtist(t.name)
      else if ("artist" in t && t.artist) goToArtist(t.artist)
      return
    case "folder": {
      let folder = t.kind === "folder" ? t.path : null
      if (!folder) {
        const file = (await t.music.load())[0]?.file_path
        folder = file ? folderOf(file) : null
      }
      if (folder) {
        useMenu.setState({ visit: { folder } })
        useSongStore.getState().setView({ kind: "folders" })
      }
      return
    }
    case "makePlaylists":
      if (t.kind === "folder") await makeFolderPlaylists(t.path)
      return
    case "edit":
      return edit(t)
    case "saveMissing":
      if (t.kind === "playlist") await savePlaylist(t, "missing")
      return
    case "editInMix":
      if (t.kind === "smart") editInMix(t)
      return
    case "rename":
      if (t.kind === "smart") {
        useSmartPlaylistStore.getState().beginEditing(t.sp)
        useMenu.setState({ dialog: { kind: "rename-smart" } })
      }
      return
    case "trim":
      if (t.kind === "songs") t.trim?.()
      return
    case "removeFromPlaylist":
      if (t.kind === "songs") {
        t.removeFromPlaylist?.(await t.music.load())
        t.done?.()
      }
      return
    case "moveUp":
    case "moveDown":
      if (t.kind === "queue") usePlayerStore.getState().reorderQueue(t.index, t.index + (id === "moveUp" ? -1 : 1))
      return
    case "show":
      return showInList()
    case "removeFromQueue":
      if (t.kind === "queue") usePlayerStore.getState().removeFromQueue(t.index)
      return
    case "keep":
    case "unkeep":
      return keep(t, id === "keep")
    case "delete":
    case "deleteSongs":
      return remove(t)
  }
}


export function run(id: ItemId, t: Target): void {
  closeMenu()
  if (t.kind === "setting") return t.reset()
  void perform(id, t).catch((e: unknown) => toast.error(errorMessage(e) ?? "That did not work"))
}
