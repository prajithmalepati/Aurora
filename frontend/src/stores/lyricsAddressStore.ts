import { create } from "zustand"
import { api } from "@/lib/api"

export const USUAL_LYRICS_HOST = "lrclib.net"

interface LyricsAddressState {
  /** the user's own; null is lrclib.net */
  address: string | null
  load: () => Promise<void>
  /** Null brings lrclib.net back. Throws, with the words to show, when it cannot be used. */
  save: (address: string | null) => Promise<void>
}

type Kept = { data: { address: string | null } }

export const useLyricsAddressStore = create<LyricsAddressState>((set) => ({
  address: null,
  load: () => api.get<Kept>("/lyrics/address").then(({ data }) => set({ address: data.address }), () => {}),
  save: async (address) => {
    const { data } = await api.put<Kept>("/lyrics/address", { address })
    set({ address: data.address })
  },
}))

export function hostOf(address: string): string {
  try {
    return new URL(address).host
  } catch {
    return address
  }
}

export function useLyricsHost(): string {
  const address = useLyricsAddressStore((s) => s.address)
  return address ? hostOf(address) : USUAL_LYRICS_HOST
}
