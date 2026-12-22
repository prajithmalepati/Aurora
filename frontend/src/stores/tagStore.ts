import { create } from "zustand"
import { api } from "@/lib/api"
import type { Tag, ApiResponse } from "@/types"
import { toast } from "@/lib/toast"

interface TagState {
  tags: Tag[]
  loading: boolean
  error: string | null

  fetchTags: () => Promise<void>
  deleteTag: (id: number) => Promise<void>
}

export const useTagStore = create<TagState>((set, get) => ({
  tags: [],
  loading: false,
  error: null,

  fetchTags: async () => {
    // placeholders only while there is nothing to show
    set((s) => ({ loading: s.tags.length === 0, error: null }))
    try {
      const res = await api.get<ApiResponse<Tag[]>>("/tags")
      set({ tags: res.data, loading: false })
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "Failed to load tags"
      set({ error: message, loading: false })
    }
  },

  deleteTag: async (id) => {
    try {
      await api.delete(`/tags/${id}`)
      await get().fetchTags()
      toast.success("Tag deleted")
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to delete tag")
      throw e
    }
  },
}))