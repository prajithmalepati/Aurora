import { useRef, useState } from "react"
import { device } from "@/lib/android"
import { useAddonStore } from "@/stores/addonStore"
import type { Addon } from "@/types"

const RELEASES = "https://github.com/yt-dlp/yt-dlp/releases/latest"

/** What stands under "Play from YouTube" where yt-dlp cannot be installed. */
export function AboutYtDlpFile({ version }: { version: string | null }) {
  const about = <a href={RELEASES} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">yt-dlp</a>
  return version
    ? <>Through the {about} file you chose, version {version}. When songs stop playing, choose a newer one.</>
    : <>This {device} can play from YouTube with the {about} file. Download the one called “yt-dlp”, without an ending, then choose it here.</>
}

export function YtDlpFile({ source, version }: { source: Addon; version: string | null }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [fault, setFault] = useState<string | null>(null)
  const take = async (file: File | undefined) => {
    if (!file) return
    setBusy(true)
    setFault(null)
    setFault(await useAddonStore.getState().giveFile(source, file))
    setBusy(false)
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className="btn-sec btn-sm" disabled={busy} aria-busy={busy || undefined} onClick={() => input.current?.click()}>
        {version ? "Choose a newer file" : "Choose the yt-dlp file"}
      </button>
      {busy && <span role="status" className="text-[13px] text-[var(--text-2)]">Getting it ready. This takes a moment the first time.</span>}
      {fault && <span role="alert" className="set-warn text-[13px]">{fault}</span>}
      <input
        ref={input} type="file" className="hidden" data-yt-dlp-file
        onChange={(e) => {
          void take(e.target.files?.[0])
          e.target.value = ""
        }}
      />
    </div>
  )
}
