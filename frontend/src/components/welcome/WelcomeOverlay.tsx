/* The first start: the song page's covers, still empty sleeves. The one in the middle is where the music folder goes, by a
   press or by dropping it. While the import runs the sleeves fill with the covers it finds; then it is Mix. */
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from "react"
import { FolderPlus } from "lucide-react"
import { AddSongDialog } from "@/components/songs/AddSongDialog"
import { KeyboardShortcutsOverlay } from "@/components/layout/KeyboardShortcutsOverlay"
import { onAndroid } from "@/lib/android"
import { stage } from "@/night/appStage"
import { useTop } from "@/night/useTop"
import { useImportStore } from "@/stores/importStore"
import { useDiscoverOffer } from "@/stores/discoverStore"
import { openSettings } from "@/stores/settingsPageStore"
import { useSongStore } from "@/stores/songStore"
import { useSleeves } from "./useSleeves"
import { forget, store, stored } from "@/lib/storage"

const WELCOME_DISMISSED_KEY = "aurora-welcome-dismissed"

// eslint-disable-next-line react-refresh/only-export-components -- helper shared with sibling modules; splitting the file is out of scope
export function dismissWelcome() {
  store(WELCOME_DISMISSED_KEY, "1")
}

// eslint-disable-next-line react-refresh/only-export-components -- helper shared with sibling modules; splitting the file is out of scope
export function resetWelcome() {
  forget(WELCOME_DISMISSED_KEY)
}

// eslint-disable-next-line react-refresh/only-export-components -- helper shared with sibling modules; splitting the file is out of scope
export function isWelcomeDismissed(): boolean {
  return stored(WELCOME_DISMISSED_KEY) === "1"
}

function openSources() {
  dismissWelcome()
  useImportStore.getState().welcome(false)
  openSettings("connections")
}

const isTauri = "__TAURI_INTERNALS__" in window

/** Ask for the options of the import; `folder` is filled in when it is known already. */
const askFor = (folder?: string) => useImportStore.getState().openDialog(leave, folder)

function leave() {
  dismissWelcome()
  const { welcome, clear } = useImportStore.getState()
  welcome(false)
  clear()
  // the songs are best seen as covers flying in
  useSongStore.getState().setView({ kind: "filter" })
}

async function choose() {
  if (!isTauri) return askFor()
  // Android has no folder dialog: the import's own dialog lists the folders
  if (onAndroid) return askFor()
  const { open } = await import("@tauri-apps/plugin-dialog")
  const folder = await open({ directory: true })
  if (typeof folder === "string") askFor(folder)
}

/** A folder over the window, and where it was let go. A browser does not say where a folder is; the app does. */
function useDrop(): { over: boolean; handlers: Record<string, (event: DragEvent) => void> } {
  const [over, setOver] = useState(false)
  useEffect(() => {
    if (!isTauri) return
    let off: (() => void) | undefined
    let gone = false
    void import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent(({ payload }) => {
          setOver(payload.type === "enter" || payload.type === "over")
          if (payload.type === "drop" && payload.paths[0]) askFor(payload.paths[0])
        }),
      )
      .then((stop) => (gone ? stop() : (off = stop)), () => {})
    return () => {
      gone = true
      off?.()
    }
  }, [])
  const stay = (event: DragEvent) => {
    event.preventDefault()
    setOver(true)
  }
  return {
    over,
    handlers: {
      onDragEnter: stay,
      onDragOver: stay,
      onDragLeave: () => setOver(false),
      onDrop: (event) => {
        event.preventDefault()
        setOver(false)
        if (!isTauri) askFor()
      },
    },
  }
}

const standOn = (foot: number) => stage.setShelfPlace({ x: 0, foot, size: 1, whole: true })

export function WelcomeOverlay() {
  const under = useRef<HTMLDivElement>(null)
  useTop(under, standOn)
  const [addSongOpen, setAddSongOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const running = useImportStore((s) => s.running)
  const progress = useImportStore((s) => s.progress)
  const result = useImportStore((s) => s.result)
  const error = useImportStore((s) => s.error)
  const { front, seen, settled } = useSleeves(running)
  const { over, handlers } = useDrop()
  const offer = useDiscoverOffer()

  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("data-first-start", true)
    useImportStore.getState().welcome(true)
    return () => {
      document.documentElement.toggleAttribute("data-first-start", false)
      useImportStore.getState().welcome(false)
    }
  }, [])

  // everything is in, and every cover has had its moment
  useEffect(() => {
    if (!result || !seen || !settled) return
    const timer = setTimeout(leave, 900)
    return () => clearTimeout(timer)
  }, [result, seen, settled])

  const waiting = !running && !seen
  const share = progress && progress.total > 0 ? progress.done / progress.total : 0

  return (
    <>
      <div className="first-start" data-over={over || undefined} {...handlers}>
        <h1 className="first-name">Aurora</h1>
        <div className="first-under" ref={under}>
          {waiting && (error || result) && (
            <p className="first-note" role="alert">
              {error ?? "There are no songs in that folder."}
            </p>
          )}
          {waiting && offer && (
            <button
              className="btn-sec mt-[26px]"
              onClick={() => {
                dismissWelcome()
                useImportStore.getState().welcome(false)
                offer.onPress()
              }}
            >
              {offer.label}
            </button>
          )}
          {!waiting && front && (
            <div className="first-found" key={front.id}>
              <h2>{front.title}</h2>
              <p>{front.artist}</p>
            </div>
          )}
        </div>
        {waiting ? (
          <>
            <button className="first-sleeve" onClick={() => void choose()}>
              <span className="first-window">
                <FolderPlus strokeWidth={1.4} aria-hidden="true" />
              </span>
              <b>Choose your music folder</b>
              {!onAndroid && <span className="first-pc">or drop it here</span>}
            </button>
            <div className="first-more">
              {/* a phone gives no path to type or choose, and has no keys */}
              {!onAndroid && <button onClick={() => setAddSongOpen(true)}>Add one song</button>}
              {!onAndroid && <button className="first-pc" onClick={() => setShortcutsOpen(true)}>Keyboard shortcuts</button>}
              <button onClick={openSources}>Add-ons and sources</button>
            </div>
          </>
        ) : (
          <>
            <div className="first-work">
              <p role="status">
                {running ? (progress ? `${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} songs` : "Looking for songs…") : (error ?? "All songs are in.")}
              </p>
              <span className="first-line" aria-hidden="true">
                <i style={{ transform: `scaleX(${running ? share : 1})` }} />
              </span>
              <div>
                {running && (
                  <button className="btn-quiet btn-sm" onClick={() => useImportStore.getState().stop()}>
                    Stop
                  </button>
                )}
                {seen > 0 && (
                  <button className="btn-sec btn-sm" onClick={leave}>
                    Go to your music
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      <AddSongDialog open={addSongOpen} onOpenChange={setAddSongOpen} />
      <KeyboardShortcutsOverlay open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </>
  )
}
