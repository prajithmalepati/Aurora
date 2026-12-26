import type { ReactNode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { draw, takeDown } from "@/test/miniDom"
import { playlistThumbnail } from "@/lib/playlistImage"
import { usePlaylistStore } from "@/stores/playlistStore"
import { PlaylistDetail } from "../PlaylistDetail"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.mock("@/lib/api", () => ({ api: { get: vi.fn() }, getBaseUrl: () => "", withToken: (url: string) => url }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("@/night/appStage", () => ({ stage: { expect: () => {} } }))
vi.mock("@/components/layout/ViewHeader", () => ({ ViewHeader: ({ lead }: { lead: ReactNode }) => lead }))
vi.mock("@/components/ui/alert-dialog", () => {
  const none = () => null
  return { AlertDialog: none, AlertDialogAction: none, AlertDialogCancel: none, AlertDialogContent: none, AlertDialogDescription: none, AlertDialogFooter: none, AlertDialogHeader: none, AlertDialogTitle: none }
})
vi.mock("@/components/songs/SongTable", () => ({ SongTable: () => null }))

afterEach(takeDown)

it("a playlist without songs has the same tile in its head as in the side bar", async () => {
  const activePlaylist = { id: 1, name: "Rainy days", songs: [], waiting: [] } as never
  usePlaylistStore.setState({ activePlaylist, detailLoading: false, fetchPlaylistDetail: async () => {} })
  const page = await draw(<PlaylistDetail playlistId={1} />)
  const grounds = page.all((props) => !!props.style).map((props) => (props.style as { background?: string }).background)
  expect(grounds).toContain(playlistThumbnail("Rainy days"))
})
