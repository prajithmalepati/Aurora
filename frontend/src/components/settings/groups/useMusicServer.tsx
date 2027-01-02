import { useEffect } from "react"
import { KeptLimit, KeptLine } from "@/components/kept/KeptRow"
import { useKept } from "@/stores/keptStore"
import { useServerStore } from "@/stores/serverStore"
import type { Server } from "@/types"
import { ADD_SERVER, ADD_STORAGE } from "../serverAdd"
import { ConnectServerRow, ConnectStorageRow, ServerRow } from "../ServerRows"
import type { DrawnSetting } from "./useConnections"
import { device } from "@/lib/android"

const SERVER = { group: "connections", section: "Your music server", words: "server navidrome jellyfin second address gonic airsonic subsonic connect stream own" } as const
const STORAGE = { group: "connections", section: "Cloud storage", words: "cloud storage webdav torbox real-debrid debrid nextcloud nas connect stream" } as const

const KEPT = { group: "connections", section: "Without a connection", words: "keep kept offline download downloads space limit storage gb" } as const

/** The first part of Connections. */
export function useMusicServer(): DrawnSetting[] {
  const servers = useServerStore((s) => s.servers)
  const kept = useKept((s) => s.status)
  useEffect(() => void useServerStore.getState().fetchServers(), [])
  const rows = (shared: typeof SERVER | typeof STORAGE, ofKind: (s: Server) => boolean) =>
    servers.filter(ofKind).map((s): DrawnSetting => ({ ...shared, id: `server-${s.id}`, name: s.name, row: <ServerRow server={s} /> }))
  return [
    ...rows(SERVER, (s) => s.kind !== "webdav"),
    { ...SERVER, ...ADD_SERVER, row: <ConnectServerRow /> },
    ...rows(STORAGE, (s) => s.kind === "webdav"),
    { ...STORAGE, ...ADD_STORAGE, row: <ConnectStorageRow /> },
    ...(kept ? [{
      ...KEPT, id: "kept", name: `Songs kept on this ${device}`,
      line: <KeptLine status={kept} />, control: <KeptLimit limit={kept.limit} onChange={(gb) => void useKept.getState().setLimit(gb)} />,
    }] : []),
  ]
}
