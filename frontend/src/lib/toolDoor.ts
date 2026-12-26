/* Programs on this computer that bring new songs, while the user lets them ask for a look. */
import { refresh } from "@/components/menu/actions"
import { followSetting, holdDoor, readDoor } from "@/lib/door"
import { libraryChanged } from "@/mix/stale"

/** The server speaks only when a look has changed the library. */
const listen = (signal: AbortSignal) =>
  readDoor("/tools/window", signal, () => {
    libraryChanged()
    void refresh().catch(() => {})
  })

export const openToolDoor = (wanted?: () => boolean) => holdDoor(listen, "/tools/off", wanted)

export function installToolDoor(): void {
  followSetting("tools", "aurora-tools", openToolDoor)
}
