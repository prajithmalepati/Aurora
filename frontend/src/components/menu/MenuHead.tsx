/* What the menu is about: its cover, its name, and whose it is. */
import { Disc3, FolderOpen, SlidersHorizontal, Tag, User, type LucideIcon } from "lucide-react"
import { CoverStack } from "@/components/playlists/CoverStack"
import { PlaylistPicture } from "@/components/playlists/PlaylistPicture"
import type { Target } from "@/lib/menuTarget"
import type { Song } from "@/types"
import { Cover } from "@/night/Cover"
import { coverId } from "@/night/covers"
import { usePlaylistStore } from "@/stores/playlistStore"
import { headOf } from "./items"

type MusicTarget = Exclude<Target, { kind: "setting" }>

const ICONS: Partial<Record<Target["kind"], LucideIcon>> = { album: Disc3, folder: FolderOpen, tag: Tag, artist: User, smart: SlidersHorizontal }

/** The first three covers that differ, lettered ones too. */
function threeOf(songs: Song[]): Song[] {
  const out = new Map<string, Song>()
  for (const song of songs) {
    if (!out.has(coverId(song))) out.set(coverId(song), song)
    if (out.size === 3) break
  }
  return [...out.values()]
}

function Picture({ target, songs }: { target: MusicTarget; songs: Song[] }) {
  const playlist = usePlaylistStore((s) => (target.kind === "playlist" ? s.playlists.find((p) => p.id === target.id) : undefined))
  if (target.kind === "playlist") return <PlaylistPicture playlist={playlist ?? target} />
  const Icon = ICONS[target.kind]
  if (target.kind === "smart") return <CoverStack kind="smart-playlists" id={target.sp.id} rule={target.sp.query}>{Icon && <Icon size={20} strokeWidth={1.75} />}</CoverStack>
  if (target.kind === "songs" && target.count > 1) {
    return (
      <span className="cover-stack">
        {threeOf(songs).map((song) => <span key={song.id}><Cover song={song} /></span>)}
      </span>
    )
  }
  return <span className="app-menu-cover">{songs[0] ? <Cover song={songs[0]} /> : Icon && <Icon size={20} strokeWidth={1.75} />}</span>
}

export function MenuHead({ target, songs }: { target: MusicTarget; songs: Song[] }) {
  const { name, line } = headOf(target, songs[0])
  return (
    <div className="app-menu-head">
      <span className="app-menu-picture" aria-hidden="true"><Picture target={target} songs={songs} /></span>
      <span className="app-menu-about">
        <b>{name}</b>
        {line && <span>{line}</span>}
      </span>
    </div>
  )
}
