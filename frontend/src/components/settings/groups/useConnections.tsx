import { useCallback, useEffect, useState } from "react"
import { X } from "lucide-react"
import { scrobbleApi } from "@/lib/scrobbleApi"
import { useAddonStore } from "@/stores/addonStore"
import type { Addon } from "@/types"
import type { ScrobbleProviderStatus } from "@/types/scrobble"
import { Switch } from "../controls"
import { AddonAdd, AddonKeyForm } from "../AddonForms"
import { ScrobbleRow } from "../ScrobbleRow"
import { GetYtDlp } from "@/components/youtube/GetYtDlp"
import { AboutYtDlpFile } from "../YtDlpFile"
import { useKeepPlayed } from "./useKeepPlayed"
import { useProxy } from "./useProxy"
import type { Setting } from "../setting"

/** Rows that are not a `Setting` of one line and one control draw themselves. */
export interface DrawnSetting extends Setting {
  row?: React.ReactNode
}

function useScrobbling() {
  const [places, setPlaces] = useState<ScrobbleProviderStatus[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string | null>>({})

  // the page works without it
  const refresh = useCallback(() => scrobbleApi.status().then(setPlaces, () => {}), [])
  useEffect(() => {
    void refresh()
    const id = setInterval(refresh, 15000)
    return () => clearInterval(id)
  }, [refresh])

  const run = async (provider: string, what: () => Promise<unknown>, otherwise: string) => {
    setBusy(provider)
    setErrors((e) => ({ ...e, [provider]: null }))
    try {
      await what()
      await refresh()
      return true
    } catch (e) {
      setErrors((all) => ({ ...all, [provider]: e instanceof Error ? e.message : otherwise }))
      return false
    } finally {
      setBusy(null)
    }
  }
  const connect = (provider: string, a: string, b?: string) =>
    run(provider, () => (provider === "lastfm" ? scrobbleApi.connectLastFm(a.trim(), b ?? "") : scrobbleApi.connectListenBrainz(a.trim(), b?.trim() || null)), "Could not connect")
  const disconnect = (provider: string) => void run(provider, () => scrobbleApi.disconnect(provider), "Could not disconnect")
  return { places, busy, errors, connect, disconnect }
}

/** YouTube plays through a program that only the listener can install, or choose as a file on a phone. */
function youTube(source: Addon, toggle: (id: string, on: boolean) => Promise<void>): DrawnSetting {
  const { id, enabled, ready, file, deno } = source
  const about = <a href="https://github.com/yt-dlp/yt-dlp" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">yt-dlp</a>
  return {
    id: "youtube", group: "connections", section: "YouTube", name: "Play from YouTube", words: "yt-dlp video online source streaming search",
    below: file || !ready || deno === false ? <GetYtDlp source={source} /> : undefined,
    line: file ? <AboutYtDlpFile version={file.version} /> : ready
      ? <>Through {about}, which is installed on this computer. YouTube is then in the side bar, and is asked only while you use it.</>
      : <>Aurora plays from YouTube through {about}, a free program that is not on this computer yet.</>,
    press: ready || enabled ? () => void toggle(id, !enabled) : undefined,
    control: <Switch label="Play from YouTube" on={enabled} busy={!ready && !enabled} onChange={(on) => void toggle(id, on)} />,
  }
}

export function useConnections(): DrawnSetting[] {
  const { addons, fetchAddons, toggleAddon, removeAddon } = useAddonStore()
  const { places, busy, errors, connect, disconnect } = useScrobbling()
  useEffect(() => {
    const look = () => void fetchAddons()
    look()
    // back from installing yt-dlp
    window.addEventListener("focus", look)
    return () => window.removeEventListener("focus", look)
  }, [fetchAddons])
  const proxy = useProxy()
  const keepPlayed = useKeepPlayed()

  return [
    ...addons.filter((a) => a.built_in).map((a) => youTube(a, toggleAddon)),
    ...(addons.some((a) => a.built_in && a.enabled) ? keepPlayed : []),
    ...addons.filter((a) => !a.built_in).map((a): DrawnSetting => {
      const name = a.name ?? a.id
      return {
        id: `addon-${a.id}`, group: "connections", section: "Add-ons", name, words: "addon add-on source online streaming search provider",
        line: <>{a.version ? `Version ${a.version}` : "Version not known"}{a.fail_count > 0 && <>. <span className="set-warn">Did not answer {a.fail_count === 1 ? "once" : `${a.fail_count} times`}.</span></>}</>,
        press: () => void toggleAddon(a.id, !a.enabled),
        below: <AddonKeyForm addon={a} />,
        control: (
          <>
            <button type="button" className="btn-quiet btn-icon" aria-label={`Remove ${name}`} title="Remove" onClick={() => void removeAddon(a.id)}>
              <X className="h-[18px] w-[18px]" strokeWidth={1.75} />
            </button>
            <Switch label={name} on={a.enabled} onChange={(on) => void toggleAddon(a.id, on)} />
          </>
        ),
      }
    }),
    {
      id: "addon-add", group: "connections", section: "Add-ons", name: "Add an add-on",
      line: "Online sources at an address you type. You can search them beside your own songs.", words: "addon add-on source online streaming search provider url install",
      below: <AddonAdd />,
    },
    ...places.filter((status) => status.available).map((status): DrawnSetting => ({
      id: status.provider, group: "connections", section: "What you listened to", name: status.provider === "lastfm" ? "Last.fm" : "ListenBrainz",
      words: "scrobble scrobbling history lastfm listenbrainz account login",
      row: <ScrobbleRow status={status} busy={busy === status.provider} error={errors[status.provider] ?? null} onConnect={connect} onDisconnect={disconnect} />,
    })),
    proxy,
  ]
}
