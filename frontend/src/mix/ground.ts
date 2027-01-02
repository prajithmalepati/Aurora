/* The covers on the ground: some from all over the library, read at the start and again when the library has changed. */
import { api } from "@/lib/api"
import { stage } from "@/night/appStage"
import type { CoverSong } from "@/night/covers"
import type { ApiResponse } from "@/types"
import { onLibraryChange } from "./stale"

/** ms without a change before they are read again: an import changes the library many times */
const REST = 2000

export function followLibrary(): () => void {
  let timer = 0
  let gone = false
  const read = () =>
    void api
      .get<ApiResponse<CoverSong[]>>("/library/covers")
      .then(({ data }) => gone || stage.setLibrary(data))
      // the ground keeps what it has
      .catch((error: unknown) => console.warn("The library's covers could not be read:", error))
  read()
  const off = onLibraryChange(() => {
    clearTimeout(timer)
    timer = window.setTimeout(read, REST)
  })
  return () => {
    gone = true
    clearTimeout(timer)
    off()
  }
}
