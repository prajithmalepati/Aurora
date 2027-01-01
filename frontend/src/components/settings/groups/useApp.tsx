import { useEffect, useState } from "react"
import { openUrl } from "@tauri-apps/plugin-opener"
import { Check, ExternalLink } from "lucide-react"
import { LicenceNotice } from "@/components/about/LicenceNotice"
import { KeyboardShortcutsOverlay } from "@/components/layout/KeyboardShortcutsOverlay"
import { OutLink } from "@/components/ui/OutLink"
import { resetWelcome } from "@/components/welcome/WelcomeOverlay"
import { device, onAndroid } from "@/lib/android"
import { api } from "@/lib/api"
import { OUTSIDE, type Outside } from "@/lib/outside"
import { toast } from "@/lib/toast"
import { checkForUpdates, lookedWhen } from "@/lib/updater"
import { useSettingsStore } from "@/stores/settingsStore"
import { useUpdateStore } from "@/stores/updateStore"
import { Action } from "../controls"
import { differs, type Setting } from "../setting"

const windows = /Win/.test(navigator.platform)
const HOME = windows ? "%LOCALAPPDATA%\\Aurora\\Aurora" : "~/.local/share/Aurora"

/** The shell opens no window of its own accord: there the system's browser is asked for. */
const openLink = (href: string) => void openUrl(href).catch(() => window.open(href, "_blank", "noopener"))

interface Health {
  status: string
  song_count: number
  db_path: string
  data_dir: string
}

const FILTERS: [string, string][] = [
  ["rock", "songs tagged “rock”"],
  ["rock AND japanese", "both tags"],
  ["rock OR pop", "one of them"],
  ["NOT jazz", "everything without jazz"],
  ["(anime OR game) AND instrumental", "in groups"],
]

function useFacts() {
  const [version, setVersion] = useState("")
  /** null while asking, false when nothing answers */
  const [health, setHealth] = useState<Health | false | null>(null)
  useEffect(() => {
    void import("@tauri-apps/api/app").then((m) => m.getVersion()).then(setVersion, () => setVersion(String(import.meta.env.VITE_APP_VERSION || "dev")))
    void api.get<Health>("/health").then(setHealth, () => setHealth(false))
  }, [])
  return { version, health }
}

const copy = (text: string, what: string) => void navigator.clipboard.writeText(text).then(() => toast.success(`${what} copied`), () => toast.error("Copying is not allowed here"))

export function useApp(): { settings: Setting[]; dialogs: React.ReactNode } {
  const { zoomLevel, zoomIn, zoomOut, setZoomLevel } = useSettingsStore()
  const { status, availableVersion, install, newest, lookFailed } = useUpdateStore()
  const { version, health } = useFacts()
  const [keysOpen, setKeysOpen] = useState(false)
  const [asking, setAsking] = useState(false)

  const check = async () => {
    setAsking(true)
    await checkForUpdates(true).finally(() => setAsking(false))
  }
  const state = health === null ? "Asking…" : !health ? "Not answering" : health.status === "ok" ? "Running" : "Running with problems"
  const folder = health ? health.data_dir : HOME
  const log = `${folder}${windows ? "\\" : "/"}aurora.log`
  const details = () => {
    const system = onAndroid ? "Android" : windows ? "Windows" : /Mac/.test(navigator.platform) ? "macOS" : "Linux"
    copy([`Aurora ${version || "unknown"}`, `Backend: ${state}`, `Songs: ${health ? health.song_count : "not known"}`, `OS: ${system}`,
      `DB: ${health ? health.db_path : `${HOME}/aurora.db`}`, `Data dir: ${folder}`].join("\n"), "Details")
  }

  // a time kept from before an update says nothing about this version
  const when = newest && newest.version === version ? lookedWhen(newest.at) : null
  const looked = lookFailed ? <>Couldn't check for updates.{when && ` This was the newest version ${when}.`}</>
    : when ? <><Check className="mr-1.5 inline h-3.5 w-3.5 align-[-2px]" strokeWidth={2} aria-hidden="true" />This is the newest version. Checked {when}.</>
    : "Aurora also checks when it starts."
  const current: [string, React.ReactNode] = [version ? `Aurora ${version}` : "Aurora", looked]
  const update: [string, React.ReactNode] = {
    idle: current,
    error: current,
    available: [`Aurora ${availableVersion} is ready`, onAndroid ? "Your browser gets the file. Open it there to install it. Your library stays as it is." : "Your library and settings stay as they are."],
    downloading: [`Aurora ${availableVersion} is on its way`, "You can go on listening."],
    installed: ["The update is in place", "Close Aurora and open it again to use it."],
  }[status] as [string, React.ReactNode]

  const link = (id: string, name: string, line: string, words: string, to: Outside): Setting => ({
    id, group: "app", section: "Help", name, line, words, press: () => openLink(OUTSIDE[to]),
    control: <OutLink to={to} className="btn-quiet btn-icon" aria-label={name}><ExternalLink className="h-[18px] w-[18px]" strokeWidth={1.75} /></OutLink>,
  })

  const all: Setting[] = [
      {
        id: "update", group: "app", section: "This app", name: update[0], line: update[1], words: "update version upgrade check install new",
        control: status === "available" && install ? <Action go onClick={() => void install()}>{onAndroid ? "Download" : "Install"}</Action>
          : status === "downloading" || status === "installed" ? <span className="set-value">{status === "installed" ? "Done" : "Loading…"}</span>
          : <Action busy={asking} onClick={() => void check()}>{asking ? "Checking…" : when || lookFailed ? "Check again" : "Check now"}</Action>,
      },
      {
        id: "zoom", group: "app", section: "This app", name: "Size of everything", line: onAndroid ? "Text, covers and buttons together." : "Text, covers and buttons together. Ctrl with + and − does the same.",
        words: "zoom scale interface text font big small larger size ui",
        control: (
          <div className="set-step" role="group" aria-label="Size of everything">
            <button type="button" onClick={zoomOut} disabled={zoomLevel <= 70} aria-label="Smaller">−</button>
            <output>{zoomLevel}%</output>
            <button type="button" onClick={zoomIn} disabled={zoomLevel >= 130} aria-label="Bigger">+</button>
          </div>
        ),
        ...differs(zoomLevel, 100, setZoomLevel),
      },
      {
        id: "keys", group: "app", section: "Help", name: "Keyboard shortcuts", line: "See them all and change the keys. Pressing ? opens the list anywhere.", words: "keys hotkeys shortcut keyboard help",
        press: () => setKeysOpen(true),
      },
      {
        id: "welcome", group: "app", section: "Help", name: "Show the first screen again", line: "Aurora starts over with the welcome. Your library stays.", words: "welcome reset onboarding tour start intro",
        control: <Action onClick={() => { resetWelcome(); window.location.reload() }}>Show</Action>,
      },
      link("report", "Report a problem", "Opens a form on GitHub.", "bug issue feedback support contact", "problem"),
      {
        id: "library", group: "app", more: true, name: "Library", words: "backend server status database songs count health",
        line: health ? `${health.song_count.toLocaleString()} songs` : "How many songs is not known", control: <span className="set-value" data-warn={health === false || undefined}>{state}</span>,
      },
      {
        id: "log", group: "app", more: true, name: "Log file", line: <span className="set-path">{log}</span>, words: "log errors debug path diagnostics",
        control: <Action onClick={() => copy(log, "Path")}>Copy path</Action>,
      },
      {
        id: "query", group: "app", more: true, name: "Typed filters in Mix", line: "“Spell it out” in Mix understands AND, OR, NOT and brackets.", words: "filter syntax query boolean and or not tags search help",
        below: <dl className="set-examples">{FILTERS.map(([query, means]) => <div key={query}><dt>{query}</dt><dd>{means}</dd></div>)}</dl>,
      },
      {
        id: "about", group: "app", end: true, section: "About Aurora", name: version ? `Aurora ${version}` : "Aurora",
        line: `A music player for the songs on your own ${device}. No account, and it plays without the internet.`,
        words: "about licence license gpl source code github author version credits parts",
        below: <LicenceNotice />,
      },
      { ...link("new", "What is new", "Every version and what changed in it.", "changelog release notes news version", "versions"), section: "About Aurora", end: true },
      {
        id: "data", group: "app", end: true, section: "About Aurora", name: "Data folder", line: <span className="set-path">{folder}</span>, words: "data directory database backup path where files",
        control: <Action onClick={() => copy(folder, "Path")}>Copy path</Action>,
      },
      {
        id: "details", group: "app", end: true, section: "About Aurora", name: "Details for a report", line: "Version, system and folders, ready to paste.", words: "diagnostics copy clipboard debug support bug",
        control: <Action onClick={details}>Copy</Action>, press: details,
      },
  ]
  // a phone has no keys, and no folder to open a path in
  const notOnPhone = ["keys", "log", "data"]
  return {
    settings: onAndroid ? all.filter((s) => !notOnPhone.includes(s.id)) : all,
    dialogs: <KeyboardShortcutsOverlay open={keysOpen} onOpenChange={setKeysOpen} />,
  }
}
