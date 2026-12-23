import { useEffect } from "react"
import { useServerStore } from "@/stores/serverStore"
import { ConnectServerRow, ServerRow } from "../ServerRows"
import type { DrawnSetting } from "./useConnections"

const SHARED = { group: "connections", section: "Your music server", words: "server navidrome gonic airsonic subsonic connect stream own" } as const

/** The first part of Connections. */
export function useMusicServer(): DrawnSetting[] {
  const servers = useServerStore((s) => s.servers)
  useEffect(() => void useServerStore.getState().fetchServers(), [])
  return [
    ...servers.map((s): DrawnSetting => ({ ...SHARED, id: `server-${s.id}`, name: s.name, row: <ServerRow server={s} /> })),
    { ...SHARED, id: "server-add", name: "Connect a server", line: "Navidrome, gonic, Airsonic and others. Its songs join your library.", row: <ConnectServerRow /> },
  ]
}
