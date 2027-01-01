import { stringInks } from "@/night/ink"
import { PLACEHOLDER_PALETTE } from "@/night/palette"
import { HEIGHT, Wave } from "@/night/wave"
import "./warmUp.css"

/*
 * The graphics card builds a program for every kind of shadow, glow and round corner when it first draws one, and the
 * picture stands still meanwhile: 60 to 160 ms for the first menu, dialog or song of every start. So one of each is
 * drawn right after the start, one after the other, too faint to be seen.
 */

const ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h10"/><circle cx="18" cy="16" r="3"/></svg>`

const MENU = `<div class="menu app-menu" data-placed style="--edge:rgb(95 130 225)">
  <div class="app-menu-top"><div class="app-menu-head">
    <span class="app-menu-picture"><span class="app-menu-cover">${ICON}</span></span>
    <span class="app-menu-about"><b>Aurora</b><span>Aurora</span></span>
  </div></div>
  <div class="app-menu-tiles"><div class="menu-item"><span class="app-menu-icon">${ICON}</span>Aurora</div></div>
  <div class="menu-item"><span class="app-menu-icon">${ICON}</span>Aurora</div>
</div>`
const DIALOG = `<div class="dialog">Aurora</div>`
const PANEL = `<div class="side-panel" data-open>Aurora<div class="chip">${ICON}Aurora</div></div>`

/** ms that each stays: long enough to be drawn, and drawn again with an entry lit */
const STAYS = 300

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** The seek wave in the middle of a song. */
function wave(): HTMLCanvasElement {
  const canvas = document.createElement("canvas")
  canvas.width = 600
  canvas.height = HEIGHT
  const pen = canvas.getContext("2d")
  if (!pen) return canvas
  const wave = new Wave()
  wave.fit(null, 200, canvas.width)
  const inks = stringInks(pen, canvas.width, PLACEHOLDER_PALETTE)
  const paint = () => {
    if (!canvas.isConnected) return
    wave.draw(pen, { width: canvas.width, progress: 0.5, flow: 1, grab: 0, pointer: [0, 0], inks })
    requestAnimationFrame(paint)
  }
  requestAnimationFrame(paint)
  return canvas
}

async function draw(what: string | HTMLCanvasElement): Promise<void> {
  const place = document.createElement("div")
  place.className = "warm-up"
  place.inert = true
  place.setAttribute("aria-hidden", "true")
  if (typeof what === "string") place.innerHTML = what
  else place.append(what)
  document.body.append(place)
  await wait(STAYS / 2)
  // what is drawn over a picture already there has programs of its own
  place.querySelector(".menu-item:last-child")?.setAttribute("aria-expanded", "true")
  await wait(STAYS / 2)
  place.remove()
}

export async function warmUp(): Promise<void> {
  for (const what of [MENU, DIALOG, PANEL]) await draw(what)
  await draw(wave())
}
