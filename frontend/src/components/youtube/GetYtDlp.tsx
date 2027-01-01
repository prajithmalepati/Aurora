/* How yt-dlp comes onto this computer, always by a press or by hand: Aurora brings no copy of it and fetches none. */
import { useState } from "react"
import { Check } from "lucide-react"
import { YtDlpFile } from "@/components/settings/YtDlpFile"
import { useAddonStore } from "@/stores/addonStore"
import type { Addon } from "@/types"
import { YtDlpSteps } from "./YtDlpSteps"

export function GetYtDlp({ source }: { source: Addon }) {
  const installing = useAddonStore((s) => s.installing)
  const [fault, setFault] = useState<string | null>(null)
  if (source.file) return <YtDlpFile source={source} version={source.file.version} />
  const onlyDeno = source.ready && source.deno === false
  if (source.ready && !onlyDeno) return <p role="status" className="get-here"><Check size={16} strokeWidth={2.2} aria-hidden="true" /> yt-dlp is installed.</p>
  const why = <p className="get-why">YouTube’s songs load more reliably with <a href="https://deno.com" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Deno</a>, a free program yt-dlp works with. It is not on this computer yet.</p>
  if (!source.can_install) return onlyDeno ? why : <YtDlpSteps />
  const name = onlyDeno ? "Deno" : "yt-dlp"
  const install = async () => {
    setFault(null)
    setFault(await useAddonStore.getState().install(source))
  }
  return (
    <div className="get">
      {installing ? (
        <div role="status">
          <p>Windows is installing {name}. This can take a minute or two.</p>
          <span className="get-line" aria-hidden="true"><i /></span>
        </div>
      ) : (
        <>
          {onlyDeno && why}
          <button type="button" className={onlyDeno ? "btn-sec btn-sm" : "btn-go"} onClick={() => void install()}>Install {name}</button>
          {fault && <p role="alert" className="set-warn">{fault}</p>}
          {!onlyDeno && (
            <details>
              <summary>Install it by hand</summary>
              <YtDlpSteps />
            </details>
          )}
        </>
      )}
    </div>
  )
}
