import { useEffect, useRef, useState } from "react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { api } from "@/lib/api"
import { errorMessage } from "@/lib/errorMessage"
import { useLyricsHost } from "@/stores/lyricsAddressStore"
import { chooseLyrics, takeBackChoice } from "@/stores/lyricsChoiceStore"
import { useSettingsStore } from "@/stores/settingsStore"
import type { Song } from "@/types"
import { lengthOf } from "./say"

interface Hit {
  id: number
  title: string | null
  artist: string | null
  album: string | null
  duration: number | null
  timed: boolean
  /** the first lines, to tell a language or another version by */
  first: string[]
}
type Answer = { data: { q: string; hits: Hit[] } }

function HitRow({ hit, song, busy, onChoose }: { hit: Hit; song: Song; busy: boolean; onChoose: () => void }) {
  return (
    <li>
      <button type="button" className="lyrics-hit" disabled={busy} onClick={onChoose}>
        <span>
          <b>{hit.title}</b>
          <small>{[lengthOf(hit, song), hit.timed ? "Follows the song" : "No timing"].filter(Boolean).join(" · ")}</small>
        </span>
        <small>{[hit.artist, hit.album].filter(Boolean).join(" · ")}</small>
        <i>{hit.first.join(" / ")}</i>
      </button>
    </li>
  )
}

/** The listener looks for the words of a song, brings their own, or says that there are none. */
export function LyricsDialog({ song, onClose }: { song: Song; onClose: () => void }) {
  const host = useLyricsHost()
  const [online] = useState(() => useSettingsStore.getState().lyricsOnlineLookup)
  const [q, setQ] = useState(online ? "" : `${song.title} ${song.artist}`)
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [own, setOwn] = useState<string | null>(null)
  const [looking, setLooking] = useState(online)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const touched = useRef(false)
  const turn = useRef(0)

  const look = async (words: string) => {
    const mine = ++turn.current
    setLooking(true)
    setProblem(null)
    try {
      const { data } = await api.get<Answer>(`/songs/${song.id}/lyrics/search?${new URLSearchParams({ q: words })}`)
      if (mine !== turn.current) return
      setHits(data.hits)
      if (!touched.current) setQ(data.q)
    } catch (e) {
      if (mine !== turn.current) return
      setHits(null)
      setProblem(errorMessage(e) ?? "The lyrics could not be looked up just now")
    }
    setLooking(false)
  }

  // with the lookup off nothing is sent before the listener says so
  const first = useRef(online)
  // eslint-disable-next-line aurora/no-new-effect -- LRCLIB is asked as soon as the dialog is there
  useEffect(() => {
    if (first.current) void look("")
    first.current = false
  })

  const keep = async (work: Promise<void>) => {
    setBusy(true)
    setProblem(null)
    try {
      await work
      onClose()
    } catch (e) {
      setProblem(errorMessage(e) ?? "The lyrics could not be kept")
      setBusy(false)
    }
  }

  const search = (e: React.SubmitEvent) => {
    e.preventDefault()
    if (q.trim()) void look(q.trim())
  }
  return (
    <Dialog open onOpenChange={(open, { reason }) => !open && !(reason === "outside-press" && own?.trim()) && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Lyrics for {song.title}</DialogTitle>
          <DialogDescription>
            {own === null ? `Your search goes to ${host}. What you pick stays with this song.` : "With or without times, as in an .lrc file. It stays with this song."}
          </DialogDescription>
        </DialogHeader>

        {own === null ? (
          <>
            <form className="lyrics-search" onSubmit={search}>
              <input
                className="field" type="text" autoComplete="off" autoFocus aria-label="Search for lyrics" placeholder="Title and artist, or a line you know"
                value={q}
                onChange={(e) => {
                  touched.current = true
                  setQ(e.target.value)
                }}
              />
              <button className="btn-go btn-sm" disabled={!q.trim()}>Search</button>
            </form>
            <div className="lyrics-hits" aria-busy={looking}>
              {hits?.length ? (
                <ul>{hits.map((hit) => <HitRow key={hit.id} hit={hit} song={song} busy={busy} onChoose={() => void keep(chooseLyrics(song.id, { hit: hit.id }))} />)}</ul>
              ) : (
                <p role="status">{looking ? "Looking…" : hits ? "Nothing found. Try fewer words, or only the title." : ""}</p>
              )}
            </div>
          </>
        ) : (
          <textarea className="field lyrics-own" autoFocus aria-label="Your lyrics" placeholder="Paste or type the lyrics here" value={own} onChange={(e) => setOwn(e.target.value)} />
        )}

        {problem && <p role="alert" className="text-[var(--danger)] text-[13px]">{problem}</p>}

        {own === null ? (
          <div className="lyrics-else">
            <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => setOwn("")}>Write or paste them</button>
            <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => void keep(chooseLyrics(song.id, "nothing"))}>It has no lyrics</button>
            <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => void keep(takeBackChoice(song.id))}>Let Aurora choose</button>
          </div>
        ) : (
          <div className="lyrics-else">
            <button type="button" className="btn-quiet btn-sm" onClick={() => setOwn(null)}>Back to the search</button>
            <button type="button" className="btn-go btn-sm ml-auto mr-3.5" disabled={busy || !own.trim()} onClick={() => void keep(chooseLyrics(song.id, { text: own }))}>Save</button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
