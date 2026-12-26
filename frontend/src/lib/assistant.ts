/* An assistant on this computer, while the user lets one: the window keeps a stream open for its
   commands, does them with the same functions as the buttons, and says what is playing. */
import { refresh } from "@/components/menu/actions"
import { api } from "@/lib/api"
import { followSetting, holdDoor, readDoor } from "@/lib/door"
import { errorMessage } from "@/lib/errorMessage"
import { buildPlaylistQueue } from "@/lib/playlistQueue"
import { goBack, requestSeek } from "@/lib/seekBridge"
import { buildSmartPlaylistQueue } from "@/lib/smartPlaylistQueue"
import { toast } from "@/lib/toast"
import { playMix } from "@/mix/play"
import { libraryChanged } from "@/mix/stale"
import { isPlayable, shuffleArray, usePlayerStore } from "@/stores/playerStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import type { ApiResponse, PlaylistDetail, Song } from "@/types"

export type Command = { id?: number } & (
  | { do: "play"; shuffle: boolean; ids?: number[]; playlist?: number; smart?: number }
  | { do: "queue"; ids: number[]; where: "next" | "end" }
  | {
      do: "control"
      action?: "pause" | "resume" | "next" | "previous"
      seek_seconds?: number
      volume?: number
      repeat?: "none" | "all" | "one"
      shuffle?: boolean
    }
  | { do: "made"; playlist: number; name: string }
  | { do: "changed"; added?: number; playlist?: string; tagged?: number }
)

const player = () => usePlayerStore.getState()
const NOTHING = "No playable files"

/** As long as the server waits for an answer. */
const WAIT = 5000
/** Whether the one who asked is still there: looked at again after every wait, before anything changes. */
type Still = () => boolean
const inTime = (still: Still) => {
  if (!still()) throw new Error("Too late")
}

/** `playMix` goes on loading long after the music starts: the answer is due at the start. */
async function playIds(ids: number[]): Promise<void> {
  const before = player().queueSeq
  let stop = () => {}
  const started = new Promise<void>((done) => {
    stop = usePlayerStore.subscribe((s) => void (s.queueSeq !== before && done()))
  })
  await Promise.race([started, playMix(ids)])
  stop()
  if (player().queueSeq === before) throw new Error(NOTHING)
}

/** A playlist is opened as its page opens it, so that its fades and trims go with it. */
async function playList(command: Extract<Command, { do: "play" }>, still: Still): Promise<void> {
  const id = command.playlist ?? command.smart
  if (id === undefined) {
    const ids = command.ids ?? []
    return playIds(command.shuffle ? shuffleArray(ids) : ids)
  }
  const songs =
    command.playlist !== undefined
      ? buildPlaylistQueue((await api.get<ApiResponse<PlaylistDetail>>(`/playlists/${id}`)).data.songs)
      : buildSmartPlaylistQueue((await api.get<ApiResponse<Song[]>>(`/smart-playlists/${id}/songs`)).data)
  const queue = command.shuffle ? shuffleArray(songs) : songs
  if (!queue.length) throw new Error(NOTHING)
  inTime(still)
  player().playSong(queue[0], queue, id)
}

async function queueSongs(ids: number[], where: "next" | "end", still: Still): Promise<void> {
  const songs = (await api.post<{ data: Song[] }>("/songs/by-ids", { ids })).data.filter(isPlayable)
  if (!songs.length) throw new Error(NOTHING)
  inTime(still)
  if (where === "next") player().playNext(songs)
  else player().addToQueue(songs)
}

/** As the transport's buttons do. */
function act(action: "pause" | "resume" | "next" | "previous"): void {
  const { currentSong, isPlaying } = player()
  if (!currentSong) throw new Error("Nothing to play")
  if (action === "next") player().skip()
  else if (action === "previous") goBack()
  else if (isPlaying === (action === "pause")) player().togglePlay()
}

function control(command: Extract<Command, { do: "control" }>): void {
  if (command.volume !== undefined) player().setVolume(command.volume / 100)
  // the button only goes round
  for (let turn = 0; command.repeat && turn < 2 && player().repeatMode !== command.repeat; turn++) {
    player().cycleRepeat()
  }
  if (command.shuffle !== undefined && command.shuffle !== player().isShuffled) player().toggleShuffle()
  if (command.action) act(command.action)
  if (command.seek_seconds !== undefined) requestSeek(command.seek_seconds)
}

function sayMade(id: number, name: string): void {
  toast.success(`Your assistant made the playlist "${name}"`, {
    duration: 10000,
    action: { label: "Undo", onClick: () => void usePlaylistStore.getState().deletePlaylist(id).catch(() => {}) },
  })
}

/** What it changed in the library, said quietly. */
function sayChanged({ added, playlist, tagged }: Extract<Command, { do: "changed" }>): void {
  const songs = (n: number) => `${n} song${n === 1 ? "" : "s"}`
  if (added) toast.message(`Your assistant added ${songs(added)} to ${playlist}`)
  if (tagged) toast.message(`Your assistant tagged ${songs(tagged)}`)
}

export async function obey(command: Command, still: Still = () => true): Promise<void> {
  switch (command.do) {
    case "play":
      return playList(command, still)
    case "queue":
      return queueSongs(command.ids, command.where, still)
    case "control":
      return control(command)
    case "made":
      sayMade(command.playlist, command.name)
      libraryChanged()
      return refresh()
    case "changed":
      sayChanged(command)
      libraryChanged()
      return refresh()
  }
}

function told() {
  const s = player()
  return {
    song: s.currentSong?.id ?? null,
    playing: s.isPlaying,
    position: s.seek,
    duration: s.duration,
    volume: s.volume,
    repeat: s.repeatMode,
    shuffle: s.isShuffled,
    index: s.queueIndex,
    queue: s.queue,
  }
}

/** Tells the server what is going on when it changes: not at every tick of the clock, which the server runs itself. */
function reporter(window: number) {
  let last: ReturnType<typeof told> | null = null
  let at = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const send = async () => {
    clearTimeout(timer)
    timer = undefined
    const now = told()
    last = now
    at = Date.now()
    // a lost report is made good by the next
    await api.post("/assistant/state", { ...now, window, queue: now.queue.map((s) => s.id) }).catch(() => {})
  }
  const changed = () => {
    const now = told()
    if (!last) return true
    const due = last.position + (last.playing ? (Date.now() - at) / 1000 : 0)
    if (Math.abs(now.position - due) > 2) return true
    return (Object.keys(now) as (keyof typeof now)[]).some((key) => key !== "position" && now[key] !== last![key])
  }
  const stop = usePlayerStore.subscribe(() => {
    if (changed()) timer ??= setTimeout(() => void send(), 100)
  })
  void send()
  return {
    send,
    stop: () => {
      clearTimeout(timer)
      stop()
    },
  }
}

/** One stream, from its opening to its end. */
async function listen(signal: AbortSignal): Promise<void> {
  let window = 0
  let report: ReturnType<typeof reporter> | undefined
  // one command after another, in the order they came
  let before = Promise.resolve()
  let ended = false
  const answer = async (command: Command, came: number) => {
    const still = () => !ended && !signal.aborted && Date.now() - came < WAIT
    // what has no number is news of something already done
    if (command.id && !still()) return
    let error: string | undefined
    try {
      await obey(command, still)
    } catch (e) {
      error = errorMessage(e) ?? "That did not work"
    }
    if (!command.id) return
    await report?.send()
    await api.post("/assistant/reply", { window, id: command.id, error }).catch(() => {})
  }
  try {
    await readDoor("/assistant/window", signal, (said) => {
      const message = said as Command & { window?: number }
      if (message.window !== undefined) {
        window = message.window
        report = reporter(window)
      } else {
        const came = Date.now()
        before = before.then(() => answer(message, came))
      }
    })
  } finally {
    ended = true
    report?.stop()
  }
}

/** Lets an assistant in until the returned function is called. */
export const openDoor = (wanted?: () => boolean) => holdDoor(listen, "/assistant/off", wanted)

/** Follows the setting. */
export function installAssistant(): void {
  followSetting("assistant", "aurora-assistant", openDoor)
}
