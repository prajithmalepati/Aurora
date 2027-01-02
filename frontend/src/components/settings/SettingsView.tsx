/* Settings: five groups at the left, one column of rows, one search over all of them. */
import { Fragment, useEffect, useRef } from "react"
import { ChevronDown, Search, X } from "lucide-react"
import { onAndroid } from "@/lib/android"
import { MOD } from "@/lib/shortcuts"
import { toast } from "@/lib/toast"
import { GROUPS, useSettingsPage, type GroupId } from "@/stores/settingsPageStore"
import { useSongStore } from "@/stores/songStore"
import { useUpdateStore } from "@/stores/updateStore"
import { useApp } from "./groups/useApp"
import { useAssistants } from "./groups/useAssistants"
import { useTools } from "./groups/useTools"
import { useConnections, type DrawnSetting } from "./groups/useConnections"
import { useFolders } from "./groups/useFolders"
import { useLook } from "./groups/useLook"
import { useLyrics } from "./groups/useLyrics"
import { useMusicServer } from "./groups/useMusicServer"
import { usePlayback } from "./groups/usePlayback"
import { findSettings, resetAll } from "./setting"
import { SettingRow } from "./SettingRow"
import "./settings.css"
import { usePhone } from "@/lib/phone"

const groupName = (id: GroupId) => GROUPS.find((g) => g.id === id)!.name

function Rows({ settings }: { settings: DrawnSetting[] }) {
  return settings.map((s, i) => (
    <Fragment key={s.id}>
      {s.section && s.section !== settings[i - 1]?.section && <h3 className="set-section">{s.section}</h3>}
      {s.row ?? <SettingRow setting={s} />}
    </Fragment>
  ))
}

function Group({ id, settings }: { id: GroupId; settings: DrawnSetting[] }) {
  const open = useSettingsPage((s) => s.more[id] ?? false)
  const toggle = useSettingsPage((s) => s.toggleMore)
  const { name, line } = GROUPS.find((g) => g.id === id)!
  const mine = settings.filter((s) => s.group === id)
  const rest = mine.filter((s) => s.more)
  const changed = mine.filter((s) => s.reset).length

  const reset = () => {
    const undo = resetAll(mine)
    toast(`${name} is as it came`, { duration: 8000, action: { label: "Undo", onClick: undo } })
  }
  return (
    <section key={id} className="set-group" aria-labelledby="set-group-name">
      {/* the group at the left says it to the eye */}
      <h2 id="set-group-name" className="sr-only">{name}</h2>
      {/* without the keys in the list, its line does not name them */}
      <p>{id === "app" && !mine.some((s) => s.id === "keys") ? line.replace("size, keys and", "size and") : line}</p>
      <Rows settings={mine.filter((s) => !s.more && !s.end)} />
      {rest.length > 0 && (
        <>
          <button type="button" className="set-more" aria-expanded={open} onClick={() => toggle(id)}>
            <ChevronDown className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden="true" />
            {open ? "Less" : "More"}
            {!open && <span>{rest.map((s) => s.name).slice(0, 3).join(", ")}{rest.length > 3 && "…"}</span>}
          </button>
          {open && <div className="set-rest"><Rows settings={rest} /></div>}
        </>
      )}
      {changed > 1 && <button type="button" className="btn-sec btn-sm set-all" onClick={reset}>Reset all in {name}</button>}
      <Rows settings={mine.filter((s) => s.end)} />
    </section>
  )
}

function Found({ settings, query }: { settings: DrawnSetting[]; query: string }) {
  const found = findSettings(settings, query, groupName) as DrawnSetting[]
  const groups = [...new Set(found.map((s) => s.group))]
  return (
    <section className="set-group" aria-label="What was found">
      <p role="status" className="set-count">
        {found.length ? `${found.length} ${found.length === 1 ? "setting" : "settings"} for “${query.trim()}”` : `Nothing found for “${query.trim()}”. Try “fade”, “folder” or “dark”.`}
      </p>
      {groups.map((id) => (
        <Fragment key={id}>
          <button type="button" className="set-section set-goto" onClick={() => useSettingsPage.getState().setGroup(id)}>{groupName(id)}</button>
          <Rows settings={found.filter((s) => s.group === id).map((s) => ({ ...s, section: undefined }))} />
        </Fragment>
      ))}
    </section>
  )
}

export function SettingsView() {
  const { group, query, setGroup, setQuery } = useSettingsPage()
  const updateReady = useUpdateStore((s) => s.status === "available")
  const folders = useFolders()
  const app = useApp()
  const all: DrawnSetting[] = [...folders.settings, ...usePlayback(), ...useLook(), ...useMusicServer(), ...useLyrics(), ...useConnections(), ...useAssistants(), ...useTools(), ...app.settings]
  // a phone has no keys to list
  const phone = usePhone()
  const settings = phone ? all.filter((s) => s.id !== "keys") : all
  const page = useRef<HTMLDivElement>(null)
  const searching = query.trim() !== ""

  // another group starts at its top, and its name is in sight
  useEffect(() => {
    page.current?.closest("[data-scroll-main]")?.scrollTo(0, 0)
    page.current?.querySelector(".set-groups [aria-current]")?.scrollIntoView({ inline: "center", block: "nearest" })
  }, [group, searching])
  useEffect(() => () => useSettingsPage.getState().setQuery(""), [])

  return (
    <div ref={page} className="settings">
      <h1 className="view-title">Settings</h1>
      <div className="set-top">
        <label className="field-box set-search">
          <Search className="h-4 w-4" aria-hidden="true" />
          <input
            type="text" role="searchbox" placeholder="Search settings" value={query} data-settings-search=""
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || !query) return
              e.stopPropagation()
              setQuery("")
            }}
          />
          {query ? (
            <button type="button" aria-label="Clear search" onClick={() => setQuery("")}><X className="h-[18px] w-[18px]" /></button>
          ) : !onAndroid && (
            <kbd>{MOD} ,</kbd>
          )}
        </label>
        <button type="button" className="btn-sec btn-sm set-done" onClick={useSongStore.getState().leaveSettings}>Done</button>
      </div>
      <nav aria-label="Groups of settings" className="set-groups">
        {GROUPS.map(({ id, name }) => (
          <button key={id} type="button" aria-current={!searching && group === id ? "page" : undefined} onClick={() => setGroup(id)}>
            {name}
            {id === "app" && updateReady && <i title="Update available" />}
          </button>
        ))}
      </nav>
      <div className="set-column">
        {searching ? <Found settings={settings} query={query} /> : <Group key={group} id={group} settings={settings} />}
      </div>
      {folders.dialogs}
      {app.dialogs}
    </div>
  )
}
