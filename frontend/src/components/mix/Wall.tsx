/* The wall of Mix: the covers of the songs it will play. */
import { useCallback, useMemo, type ReactNode } from "react"
import { CoverWall } from "@/components/wall/CoverWall"
import type { WallOf } from "@/components/wall/useCoverWall"
import { coverTarget } from "@/components/menu/coverTarget"
import type { LibraryIndex } from "@/mix/index"
import type { Wall as MixWall } from "@/mix/model"
import { useMix } from "@/mix/store"
import { coverSongOf, labelOf } from "@/mix/wall"
import { toSceneCover } from "@/night/covers"
import { wallLayout } from "@/night/layout"
import { usePlayerStore } from "@/stores/playerStore"

const memory = {
  read: () => useMix.getState().scroll,
  keep: (scroll: number) => useMix.setState({ scroll }),
}

interface WallProps {
  index: LibraryIndex | null
  wall: MixWall | null
  menuOpen: boolean
  header: ReactNode
  onHead: (height: number) => void
  /** play the mix from this place in `wall.songs` */
  onPlay: (from: number) => void
}

export function Wall({ index, wall, menuOpen, header, onHead, onPlay }: WallProps) {
  const byName = useMemo(() => new Map(index?.coverKey.map((key, cover) => [key, cover])), [index])
  const covers = useMemo<WallOf | null>(
    () =>
      index &&
      wall && {
        ids: Array.from(wall.covers, (c) => index.coverKey[c]),
        cover: (id) => {
          const cover = byName.get(id)
          return cover === undefined ? undefined : toSceneCover(coverSongOf(index, cover))
        },
        expected: index.coverKey.length,
      },
    [index, wall, byName],
  )
  const label = useCallback((at: number) => labelOf(index!, wall!, at), [index, wall])
  const song = useCallback((at: number) => coverSongOf(index!, wall!.covers[at]), [index, wall])
  const menu = useCallback((at: number) => coverTarget(index!, wall!, at), [index, wall])
  const press = (at: number) => {
    const from = wall!.starts[at]
    const player = usePlayerStore.getState()
    if (player.currentSong?.id === index!.columns.id[wall!.songs[from]]) player.togglePlay()
    else onPlay(from)
  }
  return <CoverWall wall={covers} layOut={wallLayout} memory={memory} quiet={menuOpen} header={header} onHead={onHead} label={label} song={song} menu={menu} onPress={press} />
}
