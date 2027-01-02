import { useRef, useState } from "react"
import { OutLink } from "@/components/ui/OutLink"
import { device } from "@/lib/android"
import { useAddonStore } from "@/stores/addonStore"
import type { Addon } from "@/types"

/** What stands under "Play from YouTube" where yt-dlp cannot be installed. */
export function AboutYtDlpFile({ version }: { version: string | null }) {
  return version
    ? <>Through the <OutLink to="ytDlp">yt-dlp</OutLink> file you chose, version {version}. When songs stop playing, take a newer one.</>
    : <>This {device} can play from YouTube through yt-dlp, a free program of about 3 MB that does not come with Aurora.</>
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
    <div className="get">
      <ol className="steps">
        <li className="steps-press">
          <OutLink to="ytDlpFile" className="btn-sec btn-sm">{version ? "Download the newest yt-dlp" : "Download yt-dlp"}</OutLink>
          <span>Your browser saves it under Downloads.</span>
        </li>
        <li className="steps-press">
          <button type="button" className="btn-sec btn-sm" disabled={busy} aria-busy={busy || undefined} onClick={() => input.current?.click()}>
            {version ? "Choose the newer file" : "Choose the yt-dlp file"}
          </button>
          <span>Come back here and take it from Downloads.</span>
        </li>
      </ol>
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
