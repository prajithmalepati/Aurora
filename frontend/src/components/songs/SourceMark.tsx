import { ArrowDownToLine, Cloud } from "lucide-react"
import { device } from "@/lib/android"
import { sourceName } from "@/lib/songSource"
import { useAddonStore } from "@/stores/addonStore"
import { usePlayed } from "@/stores/playedStore"
import { useServerStore } from "@/stores/serverStore"
import type { Song } from "@/types"

/** Which add-on or server a song is from; nothing for a file. Where room is short its name goes before the title does. */
export function SourceMark({ song }: { song: Pick<Song, "id" | "source" | "missing"> }) {
  const addons = useAddonStore((s) => s.addons)
  const servers = useServerStore((s) => s.servers)
  const kept = usePlayed((s) => s.here.has(song.id))
  const name = sourceName(song.source, addons, servers)
  if (!name) return null
  const Icon = kept ? ArrowDownToLine : Cloud
  const said = song.missing ? `Not found on ${name}` : kept ? `${name}, kept on this ${device}` : name
  return (
    <span
      title={said}
      className="inline-flex shrink-[1000] min-w-[22px] items-center gap-0.5 px-1.5 py-0.5 rounded text-[13px] font-medium bg-[var(--fill-soft)] text-[var(--text-2)]"
    >
      <Icon className="h-2.5 w-2.5 shrink-0" role={kept ? "img" : undefined} aria-label={kept ? `Kept on this ${device}` : undefined} />
      <span className="truncate">{song.missing ? said : name}</span>
    </span>
  )
}
