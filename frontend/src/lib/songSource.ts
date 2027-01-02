/* Where a song comes from: a file, an add-on or a server of the user's. */
import { addonName } from "@/lib/addonName"
import { getBaseUrl, withToken } from "@/lib/api"
import { isGuest } from "@/lib/guestSongs"
import { artworkProxyUrl } from "@/lib/remoteArtwork"
import type { Addon, Server } from "@/types"

export type SongSource = { kind: "file" } | { kind: "addon"; id: string } | { kind: "server"; id: number }

export type CoverSize = 160 | 480

export function sourceOf(source: string | null | undefined): SongSource {
  if (source?.startsWith("addon:")) return { kind: "addon", id: source.slice("addon:".length) }
  const server = /^server:(\d+)$/.exec(source ?? "")
  return server ? { kind: "server", id: Number(server[1]) } : { kind: "file" }
}

/** From a source that comes with Aurora: its sidecar finds the sound by itself, no address has to be asked for. */
export const comesWithAurora = (source: string | null | undefined) => !!source?.startsWith("addon:aurora.")

/** Whether a source that comes with Aurora can be asked for a song: it is switched on, and the program it needs is there. */
export const canAsk = (source: string | null | undefined, addons: Addon[]) =>
  comesWithAurora(source) && !addons.some((a) => `addon:${a.id}` === source && !(a.enabled && a.ready !== false))

/** What to call the add-on or server a song is from; null for a file. */
export function sourceName(source: string | null | undefined, addons: Addon[], servers: Server[]): string | null {
  const from = sourceOf(source)
  if (from.kind === "addon") return addonName(source!, addons)
  if (from.kind === "server") return servers.find((s) => s.id === from.id)?.name ?? "Music server"
  return null
}

/** The picture of a song that has none in the library, without a token, for callers that send it as a header. */
export function coverAddress(song: { source?: string | null; artwork_url?: string | null }, size: CoverSize): string | undefined {
  const from = sourceOf(song.source)
  if (from.kind !== "server") {
    const address = artworkProxyUrl(song.artwork_url, from.kind === "addon" ? from.id : undefined)
    return address && size > 160 && comesWithAurora(song.source) ? `${address}&size=${size}` : address
  }
  // the sidecar's own path; anything else would be handed the token
  if (!song.artwork_url || !/^\/api\/servers\/\d+\/cover\/[^/?#]+$/.test(song.artwork_url)) return undefined
  return `${getBaseUrl()}${song.artwork_url}?size=${size}`
}

export function coverSrc(song: { source?: string | null; artwork_url?: string | null }, size: CoverSize): string | undefined {
  const address = coverAddress(song, size)
  return address && withToken(address)
}

/** Said to the sidecar with every song of a source that comes with Aurora. Opus keeps highs that AAC leaves out, but some
 *  windows cannot play it, such as those of an older macOS. */
export const OPUS = typeof Audio !== "undefined" && new Audio().canPlayType('audio/webm; codecs="opus"') ? "?opus=true" : ""

/** The sidecar's path to the sound; null for an add-on song, whose address has to be asked for first. */
export function soundPath(song: { id: number; source?: string | null; external_id?: string | null }): string | null {
  const from = sourceOf(song.source)
  if (from.kind === "addon") {
    if (!comesWithAurora(song.source)) return null
    if (!isGuest(song)) return `/api/songs/${song.id}/remote-stream${OPUS}`
    return song.external_id ? `/api/addons/${encodeURIComponent(from.id)}/listen/${encodeURIComponent(song.external_id)}${OPUS}` : null
  }
  return `/api/songs/${song.id}/${from.kind === "file" ? "stream" : "remote-stream"}`
}

/** The server's path to its levels; null for a song of an add-on that is not in the library. */
export function levelsPath(song: { id: number; source?: string | null; external_id?: string | null }): string | null {
  const from = sourceOf(song.source)
  if (!isGuest(song)) return `/songs/${song.id}/levels`
  if (from.kind !== "addon" || !comesWithAurora(song.source) || !song.external_id) return null
  return `/addons/${encodeURIComponent(from.id)}/levels/${encodeURIComponent(song.external_id)}`
}

export function streamUrl(song: Parameters<typeof soundPath>[0]): string | null {
  const path = soundPath(song)
  return path && withToken(`${getBaseUrl()}${path}`)
}
