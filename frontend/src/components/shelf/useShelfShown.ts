import { useStage } from "@/night/stage"
import { useSettingsStore } from "@/stores/settingsStore"

/** Whether a page may show its covers: they are wanted, there are some, and there is 3D graphics to draw them. */
export function useShelfShown(covers: unknown[] | undefined): boolean {
  const wanted = useSettingsStore((s) => s.coversAbove)
  const flat = useStage((s) => s.flat)
  return wanted && !flat && !!covers?.length
}
