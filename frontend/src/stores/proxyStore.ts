import { create } from "zustand"
import { api } from "@/lib/api"

export interface ProxyForm {
  address: string
  username: string
  password: string
}

interface Kept {
  /** without the name and password, which never come back here */
  address: string | null
  signs_in: boolean
  /** secrets.json cannot be read: nothing goes online, as it may name a proxy */
  unreadable: boolean
}

interface ProxyState extends Kept {
  /** what came of the one try after saving; null before that */
  works: boolean | null
  load: () => Promise<void>
  /** Null removes it. Throws, with the words to show, when it cannot be saved. */
  save: (form: ProxyForm | null) => Promise<void>
}

export const useProxyStore = create<ProxyState>((set) => ({
  address: null,
  signs_in: false,
  unreadable: false,
  works: null,
  load: () => api.get<{ data: Kept }>("/proxy").then(({ data }) => set(data), () => {}),
  save: async (form) => {
    const { data } = await api.put<{ data: Kept & { works: boolean | null } }>("/proxy", form ?? { address: null })
    set(data)
  },
}))
