/* Mounts the scene and the seek string with made-up data. `window.night` counts renders and frames, to check that
   React stays out of the frame loop and that a paused, still page asks for no frames. */
import { useEffect, useMemo, useRef, useState } from "react"
import { DevClock, makeLevels, makeLibrary } from "./devData"
import { wallLayout, type Box } from "./layout"
import { PLACEHOLDER_PALETTE, paletteFor, type Palette } from "./palette"
import { litCss } from "./ink"
import { Scene, type Mode, type SceneFrame } from "./scene"
import { SeekString } from "./SeekString"
import { squircle } from "./shape"

const counts = { renders: 0, frames: 0 }
Object.assign(window, { night: counts })

export function DevPage() {
  const { covers, songs } = useMemo(() => makeLibrary(), [])
  const [index, setIndex] = useState(12)
  const [playing, setPlaying] = useState(true)
  const [lifted, setLifted] = useState(false)
  const [mode, setMode] = useState<Mode>("full")
  const [buffering, setBuffering] = useState(false)
  const [boxes, setBoxes] = useState<Box[]>([])
  const [height, setHeight] = useState(0)
  const [palette, setPalette] = useState<Palette>(PLACEHOLDER_PALETTE)
  const [flat, setFlat] = useState(false)

  const song = songs[index]
  const cover = covers[index]
  const levels = useMemo(() => makeLevels(song.duration), [song])

  const [clock] = useState(() => new DevClock())
  const getPosition = clock.get
  const [position, setPosition] = useState(48)
  const seek = (to: number) => {
    clock.set(to)
    scene.current?.touch()
    setPosition(to)
  }
  const play = (on: boolean) => {
    clock.set(getPosition(), on)
    setPosition(getPosition())
    setPlaying(on)
  }
  const go = (next: number) => {
    clock.set(0, true)
    setPosition(0)
    setIndex((next + songs.length) % songs.length)
    setPlaying(true)
  }

  const root = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const header = useRef<HTMLElement>(null)
  const top = useRef<HTMLSpanElement>(null)
  const footer = useRef<HTMLElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const mini = useRef<HTMLSpanElement>(null)
  const scene = useRef<Scene | null>(null)

  useEffect(() => {
    let key = ""
    const onFrame = (frame: SceneFrame) => {
      counts.frames++
      if (frame.key !== key) {
        key = frame.key
        root.current!.style.setProperty("--night-lit", litCss(key))
      }
      mini.current!.style.visibility = frame.flying ? "hidden" : ""
    }
    const made = new Scene(canvas.current!, { covers, onFrame })
    scene.current = made
    setFlat(!made.gpu)
    mini.current!.style.clipPath = squircle(48, 48, 12)

    const layout = () => {
      const width = window.innerWidth
      const tall = window.innerHeight
      const head = header.current!.offsetHeight + 12
      const glass = (element: HTMLElement, key: "top" | "back" | "bar", r: number, frost: number) => {
        const b = element.getBoundingClientRect()
        return { key, x: b.x, y: b.y, w: b.width, h: b.height, r, frost }
      }
      made.setViewport(width, tall, window.devicePixelRatio)
      made.setChrome({
        head,
        mini: mini.current!.getBoundingClientRect(),
        glass: [
          glass(top.current!, "top", 20, 3.6),
          glass(back.current!, "back", 21, 3.4),
          glass(footer.current!, "bar", 38, 3.5),
        ],
      })
      const wall = wallLayout(covers.length, width, tall, head)
      made.setBoxes(wall.boxes.map((b, i) => ({ ...b, id: covers[i].id })))
      setBoxes(wall.boxes)
      setHeight(wall.height)
    }
    void document.fonts.ready.then(() => {
      if (scene.current === made) layout()
    })
    const move = (event: PointerEvent) => {
      const hit = (event.target as Element).closest<HTMLElement>(".hit")
      const b = hit?.getBoundingClientRect()
      made.setPointer({
        x: event.clientX,
        y: event.clientY,
        overWall: !!(event.target as Element).closest(".wall") && event.pointerType !== "touch",
        hover: event.pointerType === "touch" ? null : (hit?.dataset.id ?? null),
        tilt: b ? [(event.clientX - b.x) / b.width - 0.5, (event.clientY - b.y) / b.height - 0.5] : [0, 0],
      })
    }
    const down = (event: PointerEvent) => {
      made.setPress((event.target as Element).closest<HTMLElement>(".hit")?.dataset.id ?? null)
      made.touch()
    }
    const up = () => made.setPress(null)
    window.addEventListener("resize", layout)
    document.addEventListener("pointermove", move)
    document.addEventListener("pointerdown", down)
    document.addEventListener("pointerup", up)
    return () => {
      window.removeEventListener("resize", layout)
      document.removeEventListener("pointermove", move)
      document.removeEventListener("pointerdown", down)
      document.removeEventListener("pointerup", up)
      made.dispose()
      scene.current = null
    }
  }, [covers])

  useEffect(() => {
    const s = scene.current!
    s.setPosition(getPosition)
    s.setLevels(song.id, levels)
    s.setSong(songs, index)
    s.setPlaying(playing)
  }, [songs, song, index, levels, playing, getPosition])
  useEffect(() => scene.current!.lift(lifted), [lifted])
  useEffect(() => scene.current!.setMode(mode), [mode])
  useEffect(() => {
    if (cover.thumbUrl) void paletteFor(cover.thumbUrl).then(setPalette)
  }, [cover])

  useEffect(() => {
    counts.renders++
  })

  const picture = (i: number, url: string | null) =>
    url ? (
      <img src={url} alt="" draggable={false} />
    ) : (
      <span style={{ background: `oklch(.32 .07 ${covers[i].hue})` }}>{covers[i].letter}</span>
    )

  return (
    <div ref={root} className={`${lifted ? "lifted" : ""} ${flat ? "flat" : ""}`}>
      <canvas ref={canvas} className="gl" aria-hidden="true" />
      <div className="wall" onScroll={(e) => scene.current?.setScroll(e.currentTarget.scrollTop)}>
        <div className="pad" style={{ height }}>
          {boxes.map((b, i) => (
            <button
              key={covers[i].id}
              className="hit"
              data-id={covers[i].id}
              aria-label={`Play ${songs[i].title} by ${songs[i].artist}`}
              style={{ left: b.x, top: b.y, width: b.size, height: b.size }}
              onClick={() => (i === index ? play(!playing) : go(i))}
            >
              {flat && picture(i, covers[i].thumbUrl)}
            </button>
          ))}
        </div>
      </div>
      <header ref={header}>
        <div className="row">
          <span className="word">Aurora</span>
          <span ref={top} className="pill">
            Dev page: made-up covers and sound
          </span>
        </div>
        <h1>Play everything</h1>
      </header>
      <button ref={back} className="back" onClick={() => setLifted(false)}>
        Back to Mix
      </button>
      <div className="big">{flat && picture(index, cover.heroUrl)}</div>
      <div className="title">
        <h2>{song.title}</h2>
        <p>{song.artist}</p>
      </div>
      <footer ref={footer}>
        <button className="who" onClick={() => setLifted(!lifted)} aria-label="Lift into Now Playing">
          <span ref={mini} className="mini">
            {picture(index, cover.thumbUrl)}
          </span>
          <span>
            <b>{song.title}</b>
            <em>{song.artist}</em>
          </span>
        </button>
        <div className="tp">
          <button onClick={() => go(index - 1)}>Prev</button>
          <button onClick={() => play(!playing)}>{playing ? "Pause" : "Play"}</button>
          <button onClick={() => go(index + 1)}>Next</button>
        </div>
        <SeekString
          position={position}
          getPosition={getPosition}
          duration={song.duration}
          playing={playing}
          onSeek={seek}
          levels={levels}
          palette={palette}
          mode={mode}
          buffering={buffering}
          trimStart={song.duration * 0.06}
          trimEnd={song.duration * 0.93}
        />
        <div className="tools">
          <button onClick={() => setLifted(!lifted)}>{lifted ? "Lower" : "Lift"}</button>
          <button onClick={() => setMode(mode === "full" ? "calm" : mode === "calm" ? "off" : "full")}>
            Mode: {mode}
          </button>
          <button onClick={() => setBuffering(!buffering)} aria-pressed={buffering}>
            Buffer
          </button>
        </div>
      </footer>
    </div>
  )
}
