import { useStage } from "@/night/stage"
import { useSettingsStore } from "@/stores/settingsStore"
import type { Song } from "@/types"

/** Whether a page may show its covers: they are wanted, there are some, and there is 3D graphics to draw them. */
export function useShelfShown(songs: Song[] | undefined): boolean {
  const wanted = useSettingsStore((s) => s.coversAbove)
  const flat = useStage((s) => s.flat)
  return wanted && !flat && !!songs?.length
}
