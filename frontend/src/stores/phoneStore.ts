/* What the bar at the bottom of a phone has open beside the pages themselves. */
import { create } from "zustand"
import { useSongStore } from "@/stores/songStore"

interface PhoneState {
  /** The library: every page and playlist, over the page that is there. */
  library: boolean
  /** All Songs stands as the search page. */
  searching: boolean
}

export const usePhoneStore = create<PhoneState>(() => ({ library: false, searching: false }))

// going anywhere puts the library away and ends the search; who wants the search page says so after that
useSongStore.subscribe((s, was) => {
  if (s.view === was.view && s.scrollToTop === was.scrollToTop) return
  usePhoneStore.setState({ library: false, searching: false })
})
