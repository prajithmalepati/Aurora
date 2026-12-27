import { onAndroid } from "@/lib/android"
import type { KeptList, KeptStatus, KeptStop } from "@/stores/keptStore"

const GB = 1024 ** 3

/** "3.2 GB", "410 MB" */
export function sizeWords(bytes: number): string {
  if (bytes < 0.1 * GB) return `${Math.round(bytes / 1024 ** 2)} MB`
  const gb = bytes / GB
  return `${gb >= 100 ? Math.round(gb) : Number(gb.toFixed(1))} GB`
}

const WHY: Record<KeptStop, string> = {
  limit: "the limit is reached",
  disk_full: "the disk is full",
  folder: "the folder cannot be written",
  sign_in: "sign in to the server again",
  unreachable: "the server does not answer",
}

/** In the head of a kept list. */
export function listWords({ songs, kept }: KeptList, stopped: KeptStop | null): string {
  const said = `${kept.toLocaleString()} of ${songs.toLocaleString()} kept`
  return stopped && kept < songs ? `${said} (${WHY[stopped]})` : said
}

/** Under "Songs kept on this computer" in Settings. */
export function keptWords({ lists, bytes, limit, stopped }: KeptStatus): { text: string; warn: string | null } {
  const text = limit === null ? sizeWords(bytes) : `${sizeWords(bytes)} of ${sizeWords(limit)}`
  const warn = {
    limit: "The limit is reached, so no more songs are kept. Choose a larger limit, or stop keeping a list.",
    disk_full: onAndroid ? "This phone is full, so no more songs are kept. Make some room on it." : "This computer's disk is full, so no more songs are kept. Make some room on it.",
    folder: "Aurora cannot write to its folder for kept songs.",
    sign_in: "Some songs are still missing. Sign in to your server again.",
    unreachable: "Some songs are still missing. The server does not answer; Aurora tries again by itself.",
  }
  if (stopped) return { text, warn: warn[stopped] }
  if (limit !== null && bytes >= 0.9 * limit) return { text, warn: "Almost full." }
  return { text: lists.length ? text : `${text}. ${onAndroid ? "Hold" : "Right-click"} a playlist or an album with songs from your server to keep it.`, warn: null }
}

export const LIMITS = [5, 10, 25, 50, 100]

export const limitOf = (limit: number | null) => (limit === null ? "none" : String(Math.round(limit / GB)))
