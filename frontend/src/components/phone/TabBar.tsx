/* The four places of a phone, at the bottom: Library, Mix, Search, Settings. */
import { Library, Search, Settings, SlidersHorizontal, type LucideIcon } from "lucide-react"
import { flushSync } from "react-dom"
import { scroller } from "@/components/layout/useShownView"
import { showCovers } from "@/mix/showCovers"
import { usePhoneStore } from "@/stores/phoneStore"
import { useSongStore } from "@/stores/songStore"
import { useUpdateStore } from "@/stores/updateStore"

type View = ReturnType<typeof useSongStore.getState>["view"]

function go(view: View, searching = false) {
  useSongStore.getState().setView(view)
  usePhoneStore.setState({ library: false, searching })
}

function Tab({ icon: Icon, label, current, onPress, dot }: { icon: LucideIcon; label: string; current: boolean; onPress: () => void; dot?: boolean }) {
  return (
    <button type="button" className="tab" aria-current={current ? "page" : undefined} onClick={onPress}>
      <Icon size={22} strokeWidth={1.6} aria-hidden="true" />
      {label}
      {dot && <span className="tab-dot" aria-label="Update available" />}
    </button>
  )
}

/** A search begins at the top, however far All Songs was scrolled. */
function goSearch() {
  useSongStore.setState((s) => ({ scrollPositions: { ...s.scrollPositions, "all-songs": 0 } }))
  // at once, so that the field is there while the press still counts and the keyboard may open
  flushSync(() => go({ kind: "all-songs" }, true))
  scroller()?.scrollTo(0, 0)
}

export function TabBar() {
  const kind = useSongStore((s) => s.view.kind)
  const { library, searching } = usePhoneStore()
  const update = useUpdateStore((s) => s.status)
  const here = library ? "library" : searching ? "search" : kind === "filter" ? "mix" : kind === "settings" ? "settings" : "library"

  return (
    <nav className="tab-bar" aria-label="Aurora">
      <Tab icon={Library} label="Library" current={here === "library"} onPress={() => usePhoneStore.setState({ library: !library })} />
      <Tab
        icon={SlidersHorizontal}
        label="Mix"
        current={here === "mix"}
        onPress={() => {
          showCovers()
          go({ kind: "filter" })
        }}
      />
      <Tab icon={Search} label="Search" current={here === "search"} onPress={goSearch} />
      <Tab
        icon={Settings}
        label="Settings"
        current={here === "settings"}
        dot={update === "available" || update === "downloading" || update === "installed"}
        onPress={() => go({ kind: "settings" })}
      />
    </nav>
  )
}
