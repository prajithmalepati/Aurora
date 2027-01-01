/* "Looking back" as a picture to keep or to show around: the sky and the covers are drawn by the app's own scene. */
import logo from "@/assets/logo.svg"
import { count, howLong, type HeardArtist, type LookingBack, type Period } from "@/lib/lookingBack"
import { coverId, toSceneCover } from "@/night/covers"
import { OWN_PALETTE, skyOver } from "@/night/palette"
import { DEFAULT_LOOK, Scene } from "@/night/scene"
import type { Song } from "@/types"

/** px on the page; the picture is twice as large */
const WIDTH = 540
const HEIGHT = 675
const SCALE = 2
/** the line the covers stand on, and where the lists begin */
const TITLE = 436
const LISTS = 476
/** ms for the covers to come and the sky to take their colours */
const SETTLES = 1800
const ROWS = 5

const FONT = '"Inter Variable", Inter, system-ui, sans-serif'

interface Shown {
  period: Period
  back: LookingBack
  artists: HeardArtist[]
}

/** One song for each cover. */
const distinct = <T extends { song: Song }>(songs: T[]) => [...new Map(songs.toReversed().map((one) => [coverId(one.song), one])).values()].toReversed()

/** The scene's own picture, or a plain sky where there is no 3D graphics. */
async function sky({ top_songs, top_albums }: LookingBack): Promise<HTMLCanvasElement> {
  const songs = distinct(top_songs)
  const copy = document.createElement("canvas")
  copy.width = WIDTH * SCALE
  copy.height = HEIGHT * SCALE
  const g = copy.getContext("2d")!
  const plain = g.createLinearGradient(0, 0, 0, copy.height)
  const colours = skyOver(OWN_PALETTE)
  plain.addColorStop(0, "#050609")
  plain.addColorStop(0.35, `rgb(${colours[0].join(" ")} / 0.5)`)
  plain.addColorStop(0.7, "#050609")
  g.fillStyle = "#050609"
  g.fillRect(0, 0, copy.width, copy.height)
  g.fillStyle = plain
  g.fillRect(0, 0, copy.width, copy.height)

  const canvas = document.createElement("canvas")
  const standing = songs.map(({ song }) => toSceneCover(song))
  // those of the albums lie on the ground too
  const covers = [...new Map([...standing, ...top_albums.map(({ song }) => toSceneCover(song))].map((cover) => [cover.id, cover])).values()]
  let ready = false
  const scene = new Scene(canvas, {
    covers,
    onPicture: (picture) => {
      if (ready) g.drawImage(picture, 0, 0, copy.width, copy.height)
    },
  })
  try {
    if (!scene.gpu) return copy
    scene.setReducedMotion(true)
    scene.setLook({ ...DEFAULT_LOOK, dim: false, brightness: 1.5 })
    scene.setFloor(covers)
    scene.setViewport(WIDTH, HEIGHT, SCALE)
    scene.setTitleTop(TITLE, 190)
    scene.setSong(songs.map(({ song }, i) => ({ id: song.id, coverId: standing[i].id, duration: song.duration ?? 0 })), 0, true)
    scene.setPlaying(true)
    scene.lift(true)
    const awake = setInterval(() => scene.touch(), 100)
    await new Promise((go) => setTimeout(go, SETTLES))
    ready = true
    scene.redraw()
    await new Promise((go) => setTimeout(go, 200))
    clearInterval(awake)
    return copy
  } finally {
    scene.dispose()
  }
}

/** Without "(2013 Remaster)" and "[From the film]": there is little room. */
const short = (title: string) => title.replace(/\s+[([].*$/, "") || title

/** `text`, cut with an ellipsis where it is wider than `width`. */
function cut(g: CanvasRenderingContext2D, text: string, width: number): string {
  if (g.measureText(text).width <= width) return text
  let end = text.length
  while (end > 1 && g.measureText(`${text.slice(0, end).trimEnd()}…`).width > width) end--
  return `${text.slice(0, end).trimEnd()}…`
}

async function draw({ period, back, artists }: Shown): Promise<HTMLCanvasElement> {
  await Promise.all([560, 720].map((weight) => document.fonts.load(`${weight} 20px ${FONT}`)))
  const picture = await sky(back)
  const g = picture.getContext("2d")!
  g.scale(SCALE, SCALE)
  const write = (text: string, x: number, y: number, size: number, weight: number, colour: string, width = WIDTH - 2 * x) => {
    g.font = `${weight} ${size}px ${FONT}`
    g.letterSpacing = `${size > 24 ? -0.03 * size : 0}px`
    g.fillStyle = colour
    g.fillText(cut(g, text, width), x, y)
  }
  // the ground goes dark under the words
  const dark = g.createLinearGradient(0, TITLE - 10, 0, LISTS + 60)
  dark.addColorStop(0, "rgb(5 6 9 / 0)")
  dark.addColorStop(1, "rgb(5 6 9 / 0.82)")
  g.fillStyle = dark
  g.fillRect(0, TITLE - 10, WIDTH, HEIGHT)
  g.shadowColor = "rgb(5 6 9 / 0.55)"
  g.shadowBlur = 24

  const edge = 36
  write(period.key === "all" ? "Everything I have heard" : `My ${period.label} in music`, edge, 62, 19, 560, "#d9dce4")
  write(howLong(back.listened_ms), edge, 122, 58, 720, "#f5f5f7")
  write(`${count(back.songs, "song")} by ${count(artists.length, "artist")}`, edge, 152, 17, 560, "#c4c7d0")

  const column = (title: string, names: string[], x: number) => {
    const width = (WIDTH - 2 * edge - 24) / 2
    write(title, x, LISTS + 22, 13, 560, "#b0b4c0", width)
    names.slice(0, ROWS).forEach((name, i) => write(name, x, LISTS + 46 + i * 23, 16, i ? 560 : 680, i ? "#dfe1e7" : "#f5f5f7", width))
  }
  column("Songs", back.top_songs.map(({ song }) => short(song.title)), edge)
  column("Artists", artists.map(({ name }) => name), WIDTH / 2 + 12)

  const mark = new Image()
  mark.src = logo
  await mark.decode()
  g.shadowBlur = 0
  g.drawImage(mark, edge, HEIGHT - 40, 18, 18)
  write("Aurora", edge + 25, HEIGHT - 26, 14, 680, "#f5f5f7")
  return picture
}

export async function savePicture(shown: Shown): Promise<void> {
  const picture = await draw(shown)
  const blob = await new Promise<Blob>((done, fail) => picture.toBlob((made) => (made ? done(made) : fail(new Error("no picture"))), "image/png"))
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = `Aurora ${shown.period.label}.png`
  document.body.append(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}
