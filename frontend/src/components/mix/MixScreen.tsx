/* What the Mix entry of the sidebar shows: the covers, or the typed query when that was asked for. */
import { QueryBuilder } from "@/components/filter/QueryBuilder"
import { useFilterStore } from "@/stores/filterStore"
import { MixView } from "./MixView"

export function MixScreen() {
  const typing = useFilterStore((s) => s.typing)
  const quickTag = useFilterStore((s) => s.isQuickTagView)
  return typing || quickTag ? <QueryBuilder /> : <MixView />
}
