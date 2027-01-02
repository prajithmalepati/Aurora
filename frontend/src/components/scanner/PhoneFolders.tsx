/* A phone has no folder dialog that gives a path: the folders that hold music, to tick. */
import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { androidMusicFolders, openAppSettings, type Music } from "@/lib/android"
import { folderChoices, offered, preticked, type Choice } from "@/lib/phoneFolders"

interface Props {
  ticked: string[]
  disabled?: boolean
  onTick: (ticked: string[]) => void
}

/** Null while asking. */
function useChoices(found: (choices: Choice[]) => void) {
  const [choices, setChoices] = useState<Choice[] | null>(null)
  const [access, setAccess] = useState<Music["access"]>("given")
  const read = useCallback(() => {
    void androidMusicFolders().then((music) => {
      const next = folderChoices(music.folders)
      setAccess(music.access)
      setChoices(next)
      found(next)
    })
  }, [found])
  // eslint-disable-next-line aurora/no-new-effect -- Android keeps the list of folders and is asked when they are shown
  useEffect(read, [read])
  const ask = () => {
    setChoices(null)
    read()
  }
  return { choices, access, ask }
}

const NONE: Record<Music["access"], { line: string; press: string }> = {
  given: { line: "No music found on this phone.", press: "Look again" },
  asked: { line: "Aurora needs your permission to see your music.", press: "Ask again" },
  never: { line: "Aurora may not see your music. In Android’s settings, open Permissions and allow “Music and audio”.", press: "Open Android’s settings" },
}

/** Nothing to choose from, and the way out of it. */
function None({ access, ask }: { access: Music["access"]; ask: () => void }) {
  const press = () => {
    if (access !== "never") return ask()
    // back from there, the music is looked for by itself
    const back = () => {
      if (document.visibilityState !== "visible") return
      document.removeEventListener("visibilitychange", back)
      ask()
    }
    document.addEventListener("visibilitychange", back)
    openAppSettings()
  }
  return (
    <div className="space-y-3">
      <p role="status" className="text-[13px] text-[var(--text-2)]">{NONE[access].line}</p>
      <Button type="button" onClick={press}>{NONE[access].press}</Button>
    </div>
  )
}

export function PhoneFolders({ ticked, disabled, onTick }: Props) {
  // the usual ones come ticked, the first time only
  const [first] = useState(() => (ticked.length ? () => {} : (next: Choice[]) => onTick(preticked(next))))
  const { choices, access, ask } = useChoices(first)

  if (!choices) return <p role="status" className="text-[13px] text-[var(--text-3)]">Looking for music…</p>
  if (!choices.length) return <None access={access} ask={ask} />
  return (
    <ul className="max-h-[32dvh] overflow-y-auto" aria-label="Folders with music">
      {offered(choices, ticked).map((c) => (
        <li key={c.path}>
          <label className="flex min-h-11 items-center gap-3 cursor-pointer select-none text-[13px]">
            <input
              type="checkbox"
              checked={ticked.includes(c.path)}
              disabled={disabled}
              onChange={(e) => onTick(e.target.checked ? [...ticked, c.path] : ticked.filter((p) => p !== c.path))}
              className="w-4 h-4 flex-shrink-0 rounded border-[var(--hair)] accent-[var(--night-lit)]"
            />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere] text-[var(--text)]">{c.name}</span>
            <span className="flex-shrink-0 tabular-nums text-[var(--text-3)]">{c.songs === 1 ? "1 song" : `${c.songs.toLocaleString()} songs`}</span>
          </label>
        </li>
      ))}
    </ul>
  )
}

/** One folder, for a watched folder that has moved: a press takes it. */
export function PhoneFolderPick({ onPick }: { onPick: (path: string) => void }) {
  const [none] = useState(() => () => {})
  const { choices, access, ask } = useChoices(none)

  if (!choices) return <p role="status" className="set-form text-[13px] text-[var(--text-3)]">Looking for music…</p>
  if (!choices.length) return <div className="set-form"><None access={access} ask={ask} /></div>
  return (
    <ul className="set-form flex-wrap max-h-[40dvh] overflow-y-auto" aria-label="Where the folder is now">
      {choices.map((c) => (
        <li key={c.path}>
          <button type="button" className="btn-sec btn-sm" onClick={() => onPick(c.path)}>{c.name}</button>
        </li>
      ))}
    </ul>
  )
}
