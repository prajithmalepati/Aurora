/* What the page YouTube shows before anything is typed: on a press, songs like those played most that are not in the library. */
import { useState } from "react"
import { RefreshCw } from "lucide-react"
import { newToYou, type Idea } from "@/lib/newToYou"
import type { Song } from "@/types"

/** What was found stays until Aurora is closed or others are asked for. */
let kept: Idea[] = []

interface NewToYouProps {
  source: string
  row: (song: Song, at: number, others: Song[]) => React.ReactNode
}

export function NewToYou({ source, row }: NewToYouProps) {
  const [ideas, setIdeas] = useState(kept)
  const [state, setState] = useState<"idle" | "asking" | "unplayed" | "none" | "failed">("idle")
  const ask = async () => {
    setState("asking")
    const found: Idea[] = []
    const tell = (idea: Idea) => {
      found.push(idea)
      setIdeas((kept = [...found]))
    }
    setState(await newToYou(source, tell).then((groups) => (groups === "unplayed" ? groups : groups ? "idle" : "none"), () => "failed"))
  }
  const asking = state === "asking"
  const words = { idle: "", asking: "Asking YouTube…", unplayed: "Play a few songs first: then Aurora knows what you like.", none: "Nothing new came up this time. Ask again for others.", failed: "YouTube did not answer." }[state]
  let at = 0
  return (
    <>
      <section className="nothing">
        <h2>{ideas.length ? "New to you" : "Search YouTube for a song or an artist."}</h2>
        <p role="status">{words || (ideas.length ? "Songs you do not have, like those you play most." : "Or hear songs you do not have, like those you play most.")}</p>
        <button type="button" className="btn-sec" disabled={asking} aria-busy={asking || undefined} onClick={() => void ask()}>
          {ideas.length > 0 && <RefreshCw className="h-4 w-4" aria-hidden="true" />}
          {ideas.length ? "Others" : "Find some"}
        </button>
      </section>
      {ideas.map(({ like, songs }) => (
        <section key={like.id} className="pb-6">
          <h3 className="sec-title px-2 pb-2">Because you play {like.title}</h3>
          {songs.map((song) => row(song, at++, songs))}
        </section>
      ))}
    </>
  )
}
