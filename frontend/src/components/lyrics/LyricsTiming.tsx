import { Minus, Plus } from "lucide-react"
import { useLyricsChoices } from "@/stores/lyricsChoiceStore"
import { shiftWords } from "./say"
import { keepShift } from "./timing"

const STEP_MS = 250

export const TimingButton = ({ song }: { song: number }) => (
  <button type="button" className="btn-quiet btn-sm" onClick={() => useLyricsChoices.setState({ timing: song })}>Too early or late?</button>
)

export function TimingTools({ song, shift }: { song: number; shift: number }) {
  return (
    <div className="lyrics-timing" role="group" aria-label="Timing of the lyrics">
      <p>Press a line just as it is sung, or move them all:</p>
      <div>
        <button type="button" className="btn-quiet btn-icon" aria-label="Show the words earlier" onClick={() => keepShift(song, shift - STEP_MS)}><Minus size={18} aria-hidden="true" /></button>
        <span role="status">{shiftWords(shift)}</span>
        <button type="button" className="btn-quiet btn-icon" aria-label="Show the words later" onClick={() => keepShift(song, shift + STEP_MS)}><Plus size={18} aria-hidden="true" /></button>
        {shift !== 0 && <button type="button" className="btn-quiet btn-sm" onClick={() => keepShift(song, 0)}>Reset</button>}
        <button type="button" className="btn-sec btn-sm" onClick={() => useLyricsChoices.setState({ timing: null })}>Done</button>
      </div>
    </div>
  )
}
