import { Cloud } from "lucide-react"
import { sourceName } from "@/lib/songSource"
import { useAddonStore } from "@/stores/addonStore"
import { useServerStore } from "@/stores/serverStore"

/** Which add-on or server a song is from; nothing for a file. Where room is short its name goes before the title does. */
export function SourceMark({ source }: { source: string | null | undefined }) {
  const addons = useAddonStore((s) => s.addons)
  const servers = useServerStore((s) => s.servers)
  const name = sourceName(source, addons, servers)
  if (!name) return null
  return (
    <span
      title={name}
      className="inline-flex shrink-[1000] min-w-[22px] items-center gap-0.5 px-1.5 py-0.5 rounded text-[13px] font-medium bg-[var(--fill-soft)] text-[var(--text-2)]"
    >
      <Cloud className="h-2.5 w-2.5 shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  )
}
