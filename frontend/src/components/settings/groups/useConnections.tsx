import { useCallback, useEffect, useState } from "react"
import { X } from "lucide-react"
import { scrobbleApi } from "@/lib/scrobbleApi"
import { useAddonStore } from "@/stores/addonStore"
import type { ScrobbleProviderStatus } from "@/types/scrobble"
import { Switch } from "../controls"
import { ScrobbleRow } from "../ScrobbleRow"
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

export function useConnections(): DrawnSetting[] {
  const { addons, fetchAddons, addAddon, toggleAddon, removeAddon } = useAddonStore()
  const { places, busy, errors, connect, disconnect } = useScrobbling()
  const [adding, setAdding] = useState(false)
  useEffect(() => void fetchAddons(), [fetchAddons])

  const add = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = e.currentTarget
    const url = String(new FormData(form).get("url")).trim()
    if (!url) return
    setAdding(true)
    await addAddon(url).then(() => form.reset(), () => {}) // the store says what went wrong
    setAdding(false)
  }

  return [
    ...addons.map((a): DrawnSetting => {
      const name = a.name ?? a.id
      return {
        id: `addon-${a.id}`, group: "connections", section: "Add-ons", name, words: "addon add-on source online streaming search provider",
        line: <>{a.version ? `Version ${a.version}` : "Version not known"}{a.fail_count > 0 && <>. <span className="set-warn">Did not answer {a.fail_count === 1 ? "once" : `${a.fail_count} times`}.</span></>}</>,
        press: () => void toggleAddon(a.id, !a.enabled),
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
      line: "Online sources you can search beside your own songs. Aurora brings none of its own.", words: "addon add-on source online streaming search provider url install",
      below: (
        <form className="set-form" onSubmit={add}>
          <input className="field" type="text" name="url" inputMode="url" placeholder="Address of the add-on" aria-label="Address of the add-on" disabled={adding} />
          <button className="btn-sec btn-sm" disabled={adding}>{adding ? "Adding…" : "Add"}</button>
        </form>
      ),
    },
    ...places.filter((status) => status.available).map((status): DrawnSetting => ({
      id: status.provider, group: "connections", section: "What you listened to", name: status.provider === "lastfm" ? "Last.fm" : "ListenBrainz",
      words: "scrobble scrobbling history lastfm listenbrainz account login",
      row: <ScrobbleRow status={status} busy={busy === status.provider} error={errors[status.provider] ?? null} onConnect={connect} onDisconnect={disconnect} />,
    })),
  ]
}
