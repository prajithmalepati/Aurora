/* Where each target's songs come from. */
import { api } from "@/lib/api"
import { fetchAlbum } from "@/components/albums/fetchAlbum"
import { isGuest } from "@/lib/guestSongs"
import { byIds } from "@/lib/songsByIds"
import { buildPlaylistQueue } from "@/lib/playlistQueue"
import { canAsk, sourceOf } from "@/lib/songSource"
import { useAddonStore } from "@/stores/addonStore"
import { readySource } from "@/stores/youtubeStore"
import { keepingOf } from "@/stores/keptStore"
import { usePlayerStore } from "@/stores/playerStore"
import { listOfPlaying } from "@/stores/playingList"
import { artistKeys } from "@/lib/artists"
import { loadIndex } from "@/mix/index"
import type { ApiResponse, Playlist, PlaylistDetail, SmartPlaylistDefinition, Song } from "@/types"
import type { About, Music, Target } from "@/lib/menuTarget"

/** For lists that are shown and played whole. */
export const ALL_SONGS = "100000"

const known = (songs: Song[], playlistId?: number): Music => ({
  known: songs,
  load: () => Promise.resolve(songs),
  playlistId,
})

const lazy = (load: () => Promise<Song[]>, playlistId?: number): Music => ({ load, playlistId })

const served = (song: Song) => sourceOf(song.source).kind === "server"

const about = (song: Song): About => ({
  album: song.album,
  artist: song.artist,
  albumBy: song.album_artist || song.artist,
  local: !!song.file_path && sourceOf(song.source).kind === "file",
  server: served(song),
  similar: !isGuest(song) || readySource() !== null,
  ...(isGuest(song) ? { guest: true } : canAsk(song.source, useAddonStore.getState().addons) && { online: true }),
})

type SongsExtra = Partial<Omit<Extract<Target, { kind: "songs" }>, "kind" | "music" | "count">>

export function songsTarget(songs: Song[], extra: SongsExtra = {}): Target {
  const facts = songs.length === 1 ? about(songs[0]) : { server: songs.some(served) }
  return { kind: "songs", music: known(songs), count: songs.length, ...facts, ...extra }
}

export function queueTarget(song: Song, index: number, current: boolean): Target {
  const { queue, queueIndex } = usePlayerStore.getState()
  // a waiting song moves among those that wait
  const up = !current && index > queueIndex + 1
  const down = !current && index > queueIndex && index < queue.length - 1
  const show = current && listOfPlaying() !== null
  return { kind: "queue", music: known([song]), index, current, up, down, show, ...about(song) }
}

interface AlbumOf {
  name: string
  artist?: string | null
  onAlbumPage?: boolean
  play?: () => void
  load?: () => Promise<Song[]>
}

export function albumTarget({ name, artist, load, ...rest }: AlbumOf): Target {
  return {
    kind: "album",
    name,
    album: name,
    albumBy: artist,
    artist: artist === "Various Artists" ? null : artist,
    keep: keepingOf({ album: name, artist }),
    music: { ...lazy(load ?? (() => fetchAlbum(name, artist))), from: { kind: "album", name, by: artist } },
    ...rest,
  }
}

export function folderTarget(path: string, recursive = true): Target {
  const params = new URLSearchParams({ path, limit: ALL_SONGS })
  if (recursive) params.set("recursive", "true")
  const load = async () => (await api.get<{ data: Song[] }>(`/folders/songs?${params}`)).data
  return { kind: "folder", path, music: { ...lazy(load), from: { kind: "folder", path } } }
}

type Counted = Pick<Playlist, "id" | "name" | "song_count" | "waiting_count" | "sought_count">

export function playlistTarget({ id, name, song_count, waiting_count = 0, sought_count = 0 }: Counted): Target {
  const load = async () => buildPlaylistQueue((await api.get<ApiResponse<PlaylistDetail>>(`/playlists/${id}`)).data.songs)
  return {
    kind: "playlist", id, name, count: song_count, missing: waiting_count + sought_count, online: sought_count > 0,
    music: lazy(load, id),
    keep: keepingOf({ playlist: id }),
  }
}

export function smartTarget(sp: SmartPlaylistDefinition): Target {
  const load = async () => (await api.get<ApiResponse<Song[]>>(`/smart-playlists/${sp.id}/songs`)).data
  return { kind: "smart", sp, music: { ...lazy(load, sp.id), from: { kind: "smart", id: sp.id } } }
}

/** The songs that have one of these values of the library index. */
async function withValue(group: "tag" | "artist", matches: (value: { value: string; label: string }) => boolean) {
  const index = await loadIndex()
  const { values, offsets, codes } = index.facets[group]
  const wanted = new Set(values.flatMap((value, code) => (matches(value) ? [code] : [])))
  const ids: number[] = []
  for (let song = 0; wanted.size && song < index.size; song++) {
    if (codes.subarray(offsets[song], offsets[song + 1]).some((code) => wanted.has(code))) ids.push(index.id[song])
  }
  return byIds(ids)
}

export function tagTarget(name: string): Target {
  return { kind: "tag", name, music: lazy(() => withValue("tag", (v) => v.label === name)) }
}

export function artistTarget(name: string): Target | null {
  if (!name || name === "Various Artists") return null
  const keys = artistKeys(name)
  return { kind: "artist", name, music: lazy(() => withValue("artist", (v) => keys.includes(v.value))) }
}
