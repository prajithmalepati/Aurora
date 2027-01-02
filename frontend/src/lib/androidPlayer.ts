/* On a phone Android's player makes the sound and holds the list, so it goes on while the page sleeps. The window
   stays the one that knows the queue: what is pressed there goes to the player, and where the player has got to,
   and what was heard meanwhile, come back. */
import { askSingers } from "@/lib/askSingers"
import { adopt, planQueue, type NativeItem, type NativeState } from "@/lib/androidQueue"
import { api, getAuroraToken, getBaseUrl } from "@/lib/api"
import { fetchContinuationSongs } from "@/lib/continuation"
import { goOnSimilar } from "@/lib/similar"
import { isGuest } from "@/lib/guestSongs"
import type { Song } from "@/types"
import { playsChanged } from "@/lib/playsChanged"
import { listenReport } from "@/lib/reportListen"
import { toast } from "@/lib/toast"
import { cutsAreUsed, isPreviewing, usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"

/** One listen as the player wrote it down; it grows until `done`. */
interface Listen {
  seq: number
  songId: number
  startedAt: number
  listenedMs: number
  spanS: number
  done: boolean
}

export interface PlayerReport extends NativeState {
  listens: Listen[]
  /** A song that could not be played, once. */
  failed?: number | null
}

export interface PlayerOrder {
  token: string
  items?: NativeItem[]
  index: number
  /** Go to `index`; without it the player keeps the song it is on. */
  jump: boolean
  positionMs: number
  play: boolean | null
  repeat: "none" | "all" | "one"
  volume: number
  pauseAtEnd: boolean
  sleepAt: number
}

export interface PlayerLink {
  set(order: PlayerOrder): Promise<void>
  state(): Promise<PlayerReport>
  ack(seqs: number[]): Promise<void>
  onChanged(run: () => void): void
}

/** A listen is written down from here on, as on a computer. */
const HEARD_MS = 3000
/** A listen still going on is told again after this much more of it. */
const AGAIN_MS = 5000
const LOOK_MS = 500

export function startAndroidPlayer(link: PlayerLink): () => void {
  let ready = false
  let found: PlayerReport | null = null
  let adopting = false
  let version = 0
  let looking = false
  let lookAgain = false
  let tail: Promise<unknown> = Promise.resolve()
  let extendedFor = ""
  let told = 0
  const posted = new Map<number, number>()
  /** songs from outside the library that were handed to the player: it only knows their ids */
  const outside = new Map<number, Song>()
  let sent = { items: "[]", rest: "", songId: 0, starts: 0, playing: false, seek: 0, queueSeq: 0 }

  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    const run = tail.then(job)
    tail = run.catch((e) => console.warn("[android] player", String(e)))
    return run
  }

  function wanted() {
    const player = usePlayerStore.getState()
    const gainMode = useSettingsStore.getState().replaygainMode
    const plan = planQueue(player, { base: getBaseUrl(), gainMode, respectTrims: cutsAreUsed() })
    const timer = player.sleepTimer
    const rest = {
      repeat: player.repeatMode,
      volume: player.volume,
      pauseAtEnd: timer?.mode === "end-of-track",
      sleepAt: timer?.mode === "minutes" ? timer.endsAt : 0,
    }
    return { player, plan, rest }
  }

  /** Tell the player what the window changed. */
  function push() {
    const { player, plan, rest } = wanted()
    const now = {
      items: JSON.stringify(plan.items),
      rest: JSON.stringify(rest),
      songId: player.currentSong?.id ?? 0,
      starts: player.songStarts,
      playing: player.isPlaying,
      seek: player.seek,
      queueSeq: player.queueSeq,
    }
    const was = sent
    sent = now
    // what was taken over from the player is not sent back to it
    const own = !adopting
    const jump = own && (now.songId !== was.songId || now.starts !== was.starts)
    const list = jump || now.items !== was.items
    if (list) for (const song of player.queue) if (song.id < 0) outside.set(song.id, song)
    const play = own && (jump || now.playing !== was.playing) ? now.playing : null
    // the song that plays, tapped again in another list, goes on where it is, as on a computer
    const seek = own && (jump || (now.seek !== was.seek && now.queueSeq === was.queueSeq))
    if (!list && play === null && !seek && now.rest === was.rest) return
    version += 1
    const order: PlayerOrder = {
      token: getAuroraToken() ?? "",
      items: list ? plan.items : undefined,
      index: plan.index,
      jump,
      positionMs: seek ? Math.round(player.seek * 1000) : -1,
      play,
      ...rest,
    }
    void inTurn(() => link.set(order))
    if (jump && now.playing) nowPlaying(now.songId)
  }

  function nowPlaying(songId: number) {
    if (!songId || songId === told || isGuest({ id: songId })) return
    told = songId
    api.post("/playback/now-playing", { song_id: songId }).catch(() => {})
  }

  function take(state: NativeState) {
    const patch = adopt(state, usePlayerStore.getState())
    if (!patch) return
    const { seek, ...others } = patch
    adopting = true
    usePlayerStore.setState({ ...others, isBuffering: false })
    usePlayerStore.getState().updateSeek(seek)
    adopting = false
    if (patch.currentSong && patch.isPlaying) nowPlaying(patch.currentSong.id)
  }

  function sleepOver(state: NativeState) {
    const timer = usePlayerStore.getState().sleepTimer
    // the page's own clock may run late: the player's word, or the time, ends the timer first
    if (timer && (state.slept || (timer.mode === "minutes" && Date.now() >= timer.endsAt))) {
      usePlayerStore.getState().clearSleepTimer()
    }
  }

  function count({ listens, playing }: PlayerReport) {
    for (const listen of listens) {
      const before = posted.get(listen.seq)
      // told again every few seconds, and with all of it once it is over or waits
      const enough = listen.done || !playing ? 1 : AGAIN_MS
      const report = listenReport(listen.songId, outside.get(listen.songId), {
        started_at: listen.startedAt,
        listened_ms: Math.round(listen.listenedMs),
        ...(listen.spanS ? { span_s: listen.spanS } : {}),
      })
      const news = report && listen.listenedMs >= HEARD_MS && (before === undefined || listen.listenedMs >= before + enough)
      if (!news) {
        if (listen.done) void link.ack([listen.seq])
        continue
      }
      posted.set(listen.seq, listen.listenedMs)
      const { currentSong } = usePlayerStore.getState()
      if (currentSong?.id === listen.songId) askSingers(currentSong)
      api.post(...report)
        .then(() => {
          playsChanged()
          if (listen.done) return link.ack([listen.seq])
        })
        .catch(() => posted.delete(listen.seq))
    }
  }

  /** At the last song of a queue that goes on: fetch what follows while the page is still awake. */
  function extend() {
    const { queue, queueIndex, queueSeq, repeatMode, isPlaying, sleepTimer } = usePlayerStore.getState()
    const last = isPlaying && repeatMode === "none" && queue.length > 0 && queueIndex >= queue.length - 1
    const mark = `${queueSeq}:${queue.length}`
    if (!last || mark === extendedFor || sleepTimer?.mode === "end-of-track") return
    if (!useSettingsStore.getState().continuePlayback || isPreviewing(usePlayerStore.getState())) return
    extendedFor = mark
    void (async () => {
      if (await goOnSimilar(queue)) return
      const songs = await fetchContinuationSongs(queue)
      const now = usePlayerStore.getState()
      // songs that came meanwhile need no others
      if (now.queueSeq !== queueSeq || now.queue.length !== queue.length || songs.length === 0) return
      now.extendQueue([], songs)
      toast(`Continuing with ${songs.length} ${songs.length === 1 ? "song" : "songs"} from your library`, { duration: 3000 })
    })()
  }

  async function look(): Promise<void> {
    if (looking) {
      lookAgain = true
      return
    }
    looking = true
    try {
      const asked = version
      const report = await inTurn(() => link.state())
      count(report)
      if (report.failed) toast.error("A song could not be played", { id: "android-failed" })
      // something was pressed since: this answer is from before it
      if (ready && asked === version) {
        take(report)
        sleepOver(report)
        extend()
      }
    } catch (e) {
      console.warn("[android] state", String(e))
    } finally {
      looking = false
    }
    if (lookAgain) {
      lookAgain = false
      await look()
    }
  }

  /** The page started while the player had a list (a reload): join it once the saved queue is back. */
  function join() {
    const player = usePlayerStore.getState()
    if (ready || !found || !player.currentSong) return
    ready = true
    // a restored queue waits; one that plays was chosen just now and wins
    if (!player.isPlaying) {
      sent = { ...sent, songId: player.currentSong.id, starts: player.songStarts }
      take(found)
    }
    push()
  }

  // the place on screen is asked for only while it moves and is seen: a sleeping page is not woken for it
  let timer: number | undefined
  function watch() {
    const moving = document.visibilityState === "visible" && usePlayerStore.getState().isPlaying
    if (moving) timer ??= window.setInterval(() => void look(), LOOK_MS)
    else {
      window.clearInterval(timer)
      timer = undefined
    }
  }

  const offPlayer = usePlayerStore.subscribe(() => {
    if (ready) push()
    else join()
    watch()
  })
  const offSettings = useSettingsStore.subscribe(() => void (ready && push()))
  const seen = () => {
    watch()
    if (document.visibilityState === "visible") void look()
  }
  document.addEventListener("visibilitychange", seen)
  link.onChanged(() => void look())
  watch()

  void inTurn(() => link.state()).then((report) => {
    count(report)
    if (report.key === null) {
      ready = true
      push()
    } else {
      found = report
      join()
    }
  }).catch(() => { ready = true })

  return () => {
    offPlayer()
    offSettings()
    document.removeEventListener("visibilitychange", seen)
    window.clearInterval(timer)
  }
}
