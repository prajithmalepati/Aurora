/* The two lists beside the menu: playlists to add to, and tags to give or take. */
import { useEffect, useRef, useState } from "react"
import { Check, Minus, Plus, type LucideIcon } from "lucide-react"
import { errorMessage } from "@/lib/errorMessage"
import { touched } from "@/lib/phone"
import { toast } from "@/lib/toast"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useTagStore } from "@/stores/tagStore"
import type { Song } from "@/types"
import { addToPlaylist, newPlaylist, setTag } from "./actions"
import { closeMenu } from "@/stores/menuStore"
import { byIds } from "@/lib/songsByIds"
import type { Target } from "@/lib/menuTarget"

type MusicTarget = Exclude<Target, { kind: "setting" }>

const failed = (e: unknown) => toast.error(errorMessage(e) ?? "That did not work")

const holds = (text: string, part: string) => text.toLowerCase().includes(part.trim().toLowerCase())

function Field({ value, onChange, onEnter, placeholder, search = false }: {
  value: string
  onChange: (value: string) => void
  onEnter: () => void
  placeholder: string
  /** The list below it is there already: a finger gets the keyboard when it asks for it. */
  search?: boolean
}) {
  const ref = useRef<HTMLInputElement>(null)
  // after the list has its place: an unplaced one cannot take the focus
  useEffect(() => {
    if (!search || !touched()) ref.current?.focus({ preventScroll: true })
  }, [placeholder, search])
  return (
    <input
      ref={ref}
      data-item="field"
      className="app-menu-field"
      value={value}
      placeholder={placeholder}
      aria-label={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault()
          onEnter()
        }
      }}
    />
  )
}

export function PlaylistList({ target, icon: Icon }: { target: MusicTarget; icon: LucideIcon }) {
  const playlists = usePlaylistStore((s) => s.playlists)
  const [search, setSearch] = useState("")
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState("")
  const own = target.kind === "playlist" ? target.id : undefined
  const shown = playlists.filter((p) => p.id !== own && holds(p.name, search))

  const add = (playlist: { id: number; name: string }) => {
    closeMenu()
    void addToPlaylist(target, playlist).catch(failed)
  }
  const create = (wanted: string) => {
    closeMenu()
    void newPlaylist(target, wanted).catch(failed)
  }

  if (naming) {
    return (
      <Field
        value={name}
        onChange={setName}
        placeholder="Name of the new playlist"
        onEnter={() => name.trim() && create(name.trim())}
      />
    )
  }
  return (
    <>
      <Field search value={search} onChange={setSearch} placeholder="Search playlists" onEnter={() => shown[0] && add(shown[0])} />
      <div className="app-menu-list">
        {shown.map((p) => (
          <button key={p.id} type="button" role="menuitem" tabIndex={-1} data-item="" className="menu-item" onClick={() => add(p)}>
            <span className="app-menu-icon" aria-hidden="true">
              <Icon size={16} strokeWidth={1.75} />
            </span>
            <span className="app-menu-name">{p.name}</span>
            <span className="app-menu-count">{p.song_count}</span>
          </button>
        ))}
        {!shown.length && <p className="app-menu-heading">No playlists found</p>}
      </div>
      <div role="separator" className="app-menu-line" />
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        data-item="new"
        className="menu-item"
        onClick={() => (search.trim() ? create(search.trim()) : setNaming(true))}
      >
        <span className="app-menu-icon" aria-hidden="true">
          <Plus size={16} strokeWidth={1.75} />
        </span>
        <span className="app-menu-name">{search.trim() ? `New playlist “${search.trim()}”` : "New playlist"}</span>
      </button>
    </>
  )
}

export function TagList({ target }: { target: MusicTarget }) {
  const tags = useTagStore((s) => s.tags)
  const [songs, setSongs] = useState<Song[] | null>(null)
  const [search, setSearch] = useState("")
  /** The songs as the last change left them. Changes wait here for each other, and the first for the songs. */
  const latest = useRef<Promise<Song[]>>(Promise.resolve([]))

  useEffect(() => {
    let stale = false
    void useTagStore.getState().fetchTags()
    // as the server has them now: a list on screen can be behind
    latest.current = target.music.load().then((list) => byIds(list.map((s) => s.id)))
    latest.current.then((list) => !stale && setSongs(list), failed)
    return () => {
      stale = true
    }
  }, [target])

  const wanted = search.trim().toLowerCase()
  const shown = tags.filter((t) => holds(t.name, search))
  const state = (name: string) => {
    const on = songs?.filter((s) => s.tags.includes(name)).length ?? 0
    return on === 0 ? "false" : on === songs!.length ? "true" : "mixed"
  }

  const set = (name: string, on: boolean) => {
    const before = latest.current
    latest.current = before.then((list) => setTag(list, name, on))
    latest.current.then(setSongs, (e) => {
      failed(e)
      latest.current = before
    })
  }

  return (
    <>
      <Field
        search
        value={search}
        onChange={setSearch}
        placeholder="Find or add a tag"
        onEnter={() => {
          if (!wanted) return
          set(wanted, true)
          setSearch("")
        }}
      />
      <div className="app-menu-list">
        {shown.map((t) => {
          const checked = state(t.name)
          return (
            <button
              key={t.id}
              type="button"
              role="menuitemcheckbox"
              aria-checked={checked}
              aria-disabled={!songs}
              tabIndex={-1}
              data-item=""
              className="menu-item"
              onClick={() => songs && set(t.name, checked !== "true")}
            >
              <span className="app-menu-icon" aria-hidden="true">
                {checked === "true" && <Check size={16} strokeWidth={1.75} />}
                {checked === "mixed" && <Minus size={16} strokeWidth={1.75} />}
              </span>
              <span className="app-menu-name">{t.name}</span>
              <span className="app-menu-count">{t.song_count}</span>
            </button>
          )
        })}
        {!shown.length && <p className="app-menu-heading">{wanted ? `Enter adds “${wanted}”` : "No tags yet"}</p>}
      </div>
    </>
  )
}
