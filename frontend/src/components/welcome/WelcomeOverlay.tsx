/* The first start: the song page's covers, still empty sleeves. Under the one in the middle a song is asked for; the music
   folder goes to the one beside it, or anywhere by dropping it. While the import runs the sleeves fill with the covers it
   finds; then it is Mix. Where Aurora has no YouTube, the folder has the middle to itself. */
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from "react"
import { FolderPlus } from "lucide-react"
import { AddSongDialog } from "@/components/songs/AddSongDialog"
import { onAndroid } from "@/lib/android"
import { stage } from "@/night/appStage"
import { useTop } from "@/night/useTop"
import { useAddonStore } from "@/stores/addonStore"
import { useImportStore } from "@/stores/importStore"
import { openSettings, type GroupId } from "@/stores/settingsPageStore"
import { useSongStore } from "@/stores/songStore"
import { FirstChoices } from "./FirstChoices"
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

function toSettings(group: GroupId) {
  dismissWelcome()
  useImportStore.getState().welcome(false)
  openSettings(group)
}

const isTauri = "__TAURI_INTERNALS__" in window

/** Ask for the options of the import; `folder` is filled in when it is known already. */
const askFor = (folder?: string) => useImportStore.getState().openDialog(leave, folder)

function leave() {
  dismissWelcome()
  const { welcome, clear } = useImportStore.getState()
  welcome(false)
  clear()
  // the songs are best seen as covers flying in; whoever goes elsewhere says so after this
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

const standOn = (foot: number) => stage.standWhole(foot)

export function WelcomeOverlay() {
  const under = useRef<HTMLDivElement>(null)
  useTop(under, standOn)
  const [addSongOpen, setAddSongOpen] = useState(false)
  const source = useAddonStore((s) => s.addons.find((a) => a.built_in))
  const unknown = useAddonStore((s) => s.reading) && !source
  const running = useImportStore((s) => s.running)
  const progress = useImportStore((s) => s.progress)
  const result = useImportStore((s) => s.result)
  const error = useImportStore((s) => s.error)
  const { front, seen, settled } = useSleeves(running)
  const { over, handlers } = useDrop()

  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("data-first-start", true)
    useImportStore.getState().welcome(true)
    return () => {
      stage.standWhole(null)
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
          {!waiting && front && (
            <div className="first-found" key={front.id}>
              <h2>{front.title}</h2>
              <p>{front.artist}</p>
            </div>
          )}
        </div>
        {waiting ? (
          <>
            {source ? (
              <FirstChoices source={source} onFolder={() => void choose()} leave={leave} />
            ) : !unknown && (
              <button className="first-sleeve" onClick={() => void choose()}>
                <span className="first-window">
                  <FolderPlus strokeWidth={1.4} aria-hidden="true" />
                </span>
                <b>Choose your music folder</b>
                {!onAndroid && <span className="first-pc">or drop it here</span>}
              </button>
            )}
            <div className="first-more">
              <button onClick={() => toSettings("connections")}>Connect your server or cloud</button>
              {!source && <button onClick={() => toSettings("folders")}>Bring your playlists</button>}
              {/* a phone gives no path to type or choose */}
              {!onAndroid && <button onClick={() => setAddSongOpen(true)}>Add one song</button>}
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
    </>
  )
}
