import { useEffect, useState } from "react"
import { toast } from "@/lib/toast"
import { useProxyStore } from "@/stores/proxyStore"
import { Action } from "../controls"
import { ProxyForm } from "../ProxyForm"
import type { Setting } from "../setting"

const LINE = "Lookups, listens, add-ons, servers outside your home and updates go through it. They see its address, not yours."

export function useProxy(): Setting {
  const { address, signs_in, unreadable, works } = useProxyStore()
  const [changing, setChanging] = useState(false)
  useEffect(() => void useProxyStore.getState().load(), [])
  const remove = () => void useProxyStore.getState().save(null).catch(() => toast.error("The proxy could not be removed"))
  return {
    id: "proxy", group: "connections", section: "Internet", name: "Proxy",
    line: (
      <>
        {LINE}
        {address && <> Now: {address}{signs_in && ", with a user name"}.</>}
        {address && works === true && <span role="status"> It works.</span>}
        {address && works === false && <> <span className="set-warn" role="alert">It is saved, but it did not answer. Until it does, nothing goes online.</span></>}
        {unreadable && <> <span className="set-warn">Aurora cannot read secrets.json in its data folder, so nothing goes online.</span></>}
      </>
    ),
    words: "proxy socks socks5 tor vpn internet ip address private privacy hide anonymous network",
    control: !changing && (
      <>
        {address && <Action onClick={remove}>Remove</Action>}
        <Action onClick={() => setChanging(true)}>{address ? "Change" : "Set up"}</Action>
      </>
    ),
    below: changing && <ProxyForm onDone={() => setChanging(false)} />,
  }
}
