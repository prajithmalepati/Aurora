/* Playlists from other players and services: a file comes in at once, a link or Spotify's download is looked at first. */
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import { broughtIn, playFromYouTube } from "@/lib/waiting"
import { usePlaylistStore } from "@/stores/playlistStore"
import { refresh } from "@/stores/refresh"
import type { ApiResponse } from "@/types"

/** A playlist as the server found it elsewhere. Nothing of it is saved yet. */
export interface FoundList {
  name: string
  songs: { title: string; artist: string; album: string | null; duration: number | null; isrc: string | null }[]
  /** how many of them are in the library */
  here: number
  name_taken: boolean
  /** the service shows only the first songs; `of` is the length of the whole list, if it says */
  cut: { first: number; of: number | null } | null
}

export interface Found {
  service: string
  lists: FoundList[]
}

interface Imported {
  playlist_id: number
  name: string
  matched_count: number
  unmatched_paths?: string[]
  unsure_count?: number
  /** those that play from YouTube, as it is switched on */
  outside_count?: number
  /** what Undo knows it by, until somebody changes it */
  stamp: string
}

const count = (n: number, one: string) => `${n.toLocaleString()} ${n === 1 ? one : `${one}s`}`
export const songsSaid = (n: number) => count(n, "song")
export const playlistsSaid = (n: number) => count(n, "playlist")

export const lookAtLink = async (url: string) => (await api.post<ApiResponse<Found>>("/playlists/look/link", { url })).data

export async function lookAtFiles(files: File[]): Promise<Found> {
  const form = new FormData()
  for (const file of files) form.append("file", file)
  return (await api.postUpload<ApiResponse<Found>>("/playlists/look/files", form)).data
}

/** Whether a file is Spotify's download or out of it. */
export const isFromSpotify = (name: string) => /\.zip$|^(playlist[ _]?\d+|yourlibrary)( ?\(\d+\))?\.json$/i.test(name)

/** What to say when a service shows only the start of a list. */
export function cutSaid(service: string, { first, of }: NonNullable<FoundList["cut"]>): string {
  const file = service === "Spotify" ? "Spotify's download or a CSV file" : "a CSV file"
  const shows = of
    ? `${service} shows only the first ${first.toLocaleString()} of the ${songsSaid(of)} in this list.`
    : `${service} shows only the first ${songsSaid(first)} of a list. This one may be longer.`
  return `${shows} To get all of them, bring in ${file}.`
}

async function send(file: Blob, name: string): Promise<Imported> {
  const form = new FormData()
  form.append("file", file, name)
  return (await api.postUpload<ApiResponse<Imported>>("/playlists/import", form)).data
}

async function takeBack(made: Imported[]) {
  try {
    const kept = await usePlaylistStore.getState().takeBack(made.map(({ playlist_id, stamp }) => ({ id: playlist_id, stamp })))
    if (kept.length === 1) toast(`“${kept[0]}” was changed since, so it stays`)
    else if (kept.length) toast(`${playlistsSaid(kept.length)} were changed since, so they stay`)
  } catch {
    toast.error(`The ${made.length === 1 ? "playlist" : "playlists"} could not be removed`)
  }
}

const undo = (made: Imported[]) => ({ label: "Undo", onClick: () => void takeBack(made) })

/** In one message: a second one would cover Undo. */
function sayOne(made: Imported) {
  const { name, matched_count, unmatched_paths, unsure_count, outside_count } = made
  const { said, more } = broughtIn(name, matched_count, unmatched_paths?.length ?? 0, unsure_count, outside_count)
  toast.success(more ? `${said}. ${more}` : said, { duration: 15000, action: undo([made]) })
}

/** Makes a playlist of a file and says what became of it. */
export async function bringInFile(file: File): Promise<void> {
  sayOne(await send(file, file.name))
  await refresh()
}

/** Makes playlists of what was found, one after the other. When one fails, those before it stay. */
export async function bringInLists(lists: FoundList[], onStep: (done: number) => void = () => {}): Promise<void> {
  const made: Imported[] = []
  let failed: unknown
  for (const { name, songs } of lists) {
    try {
      made.push(await send(new Blob([JSON.stringify({ playlist: { name }, songs })], { type: "application/json" }), "list.json"))
    } catch (e) {
      failed = e
      break
    }
    onStep(made.length)
  }
  if (made.length) await refresh()
  if (failed) {
    const why = failed instanceof Error ? failed.message : "The playlists could not be saved"
    if (made.length) toast.error(`${why}. ${made.length} of ${playlistsSaid(lists.length)} came in.`, { duration: 15000, action: undo(made) })
    else toast.error(why)
  } else if (made.length === 1) {
    sayOne(made[0])
  } else {
    const here = made.reduce((n, m) => n + m.matched_count, 0)
    const unsure = made.reduce((n, m) => n + (m.unsure_count ?? 0), 0)
    const outside = made.reduce((n, m) => n + (m.outside_count ?? 0), 0)
    const missing = made.reduce((n, m) => n + (m.unmatched_paths?.length ?? 0), 0) - unsure - outside
    const rest = [
      outside && ` ${playFromYouTube(outside)}`,
      missing && ` ${songsSaid(missing)} ${missing === 1 ? "waits as a gray row until it is" : "wait as gray rows until they are"} in your library.`,
      unsure && ` Aurora is not sure about ${songsSaid(unsure)}. Open the playlists to answer.`,
    ].filter(Boolean).join("")
    toast.success(`${playlistsSaid(made.length)} came in, with ${songsSaid(here)} of yours.${rest}`, { duration: 15000, action: undo(made) })
  }
}
