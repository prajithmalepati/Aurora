import { api } from "@/lib/api"
import type { ApiResponse, Song } from "@/types"

const SHOWN = 8
const PAGE = 100

/** The first few songs of the whole library that match `query` and are not in `without`. */
export async function findSongs(query: string, without: Set<number>): Promise<Song[]> {
  const found: Song[] = []
  for (let offset = 0; ; offset += PAGE) {
    const params = new URLSearchParams({ search: query, sort: "match", limit: String(PAGE), offset: String(offset) })
    const { data } = await api.get<ApiResponse<Song[]>>(`/songs?${params}`)
    found.push(...data.filter((s) => !without.has(s.id)))
    if (found.length >= SHOWN || data.length < PAGE) return found.slice(0, SHOWN)
  }
}
