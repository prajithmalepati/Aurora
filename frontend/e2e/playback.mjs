// Real-browser playback checks for the audio orchestrator.
// Usage: node e2e/playback.mjs [scenario ... | --shard=1/8]   (no args = all). "mix" needs ffmpeg.
import { fakeYouTube } from "./fakeYouTube.mjs"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer, request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { crc32 } from "node:zlib"
import {
  openApp, scanAudio, songsByFile, setCrossfade, setRepeat, playQueue, next,
  sample, maxSeekBySong, readState, sleep, apiCall, API, APP, TOKEN, AUDIO_DIR, keepServers,
} from "./harness.mjs"
import { fakeSubsonic } from "./fakeSubsonic.mjs"
import { fakeWebdav } from "./fakeWebdav.mjs"
import { startBridge } from "./bridge.mjs"

const failures = []
function check(name, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`)
  if (!ok) failures.push(name)
}

/** The open list of a dropdown, and one of its options taken with the pointer. */
const openList = (page) => page.locator('.menu[role="listbox"]')
async function choose(page, control, name) {
  await control.click()
  await openList(page).getByRole("option", { name, exact: true }).click()
  await openList(page).waitFor({ state: "detached" })
}

/** Longest stretch (ms) during which a song was playing but its seek did not move. */
function longestFreeze(samples) {
  let worst = 0
  let since = null
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]
    const b = samples[i]
    const stuck = a.songId === b.songId && b.isPlaying && a.isPlaying && a.seek === b.seek
    if (stuck) {
      since ??= a.t
      worst = Math.max(worst, b.t - since)
    } else {
      since = null
    }
  }
  return worst
}

/** Five seconds further, as a listener would press it. */
async function skipAhead(page, times) {
  await page.locator('input[type="range"][aria-label="Seek"]').first().evaluate((input) => input.focus())
  for (let i = 0; i < times; i++) await page.keyboard.press("ArrowRight")
}

/** Three short tracks back to back must each start, keep moving, and the queue must end. */
async function chain(ctx, xfadeSec, files) {
  const { page, lib } = ctx
  const songs = files.map((f) => lib.get(f))
  await setRepeat(page, "none")
  await setCrossfade(page, xfadeSec)
  await playQueue(page, songs)
  const total = songs.reduce((n, s) => n + s.duration, 0)
  const samples = await sample(page, total * 1000 + 4000)
  const seen = [...new Set(samples.map((s) => s.songId).filter((x) => x != null))]
  const max = maxSeekBySong(samples)
  const last = songs[songs.length - 1]
  const heard = songs.map((s) => max.get(s.id) ?? 0)
  const tag = `xfade=${xfadeSec}`
  check(`${tag}: every queued song became current`, songs.every((s) => seen.includes(s.id)),
    `seen ${JSON.stringify(seen)} want ${JSON.stringify(songs.map((s) => s.id))}`)
  check(`${tag}: last song played to its end`, (max.get(last.id) ?? 0) >= last.duration - 1,
    `max seek ${(max.get(last.id) ?? 0).toFixed(2)} of ${last.duration.toFixed(2)}`)
  // a fade takes at most half of either song
  const fade = (i) => (i === songs.length - 1 ? 0 : Math.min(xfadeSec, songs[i].duration / 2, songs[i + 1].duration / 2))
  check(`${tag}: every song is heard up to its fade`,
    songs.every((s, i) => heard[i] >= s.duration - fade(i) - 1), heard.map((h) => h.toFixed(1)).join(", "))
  const freeze = longestFreeze(samples)
  check(`${tag}: seek never froze while playing`, freeze < 1500, `longest freeze ${freeze} ms`)
  const final = samples[samples.length - 1]
  check(`${tag}: queue ended stopped`, final.isPlaying === false && final.playingHowls === 0,
    JSON.stringify(final))
  const maxHowls = Math.max(...samples.map((s) => s.playingHowls))
  check(`${tag}: never more than two sounds at once`, maxHowls <= 2, `max ${maxHowls}`)
}

/** Repeat-one: loop a track; after skipping (and the skip's own crossfade),
 *  exactly one sound must be playing. The looped track is long enough that an
 *  orphaned loop engine would still be audible when we count. */
async function repeatOneSkip(ctx, xfadeSec, loopFile) {
  const { page, lib } = ctx
  const a = lib.get(loopFile)
  const b = lib.get(loopFile === "tone_16_44.flac" ? "len_20s.flac" : "tone_16_44.flac")
  await setCrossfade(page, xfadeSec)
  await setRepeat(page, "one")
  await playQueue(page, [a, b])
  // Long enough for at least one loop (trigger at duration - xfade, or the end)
  const loopSamples = await sample(page, (a.duration - xfadeSec) * 1000 + 3000)
  const seekResets = loopSamples.filter((s, i) => i > 0 && s.seek + 1 < loopSamples[i - 1].seek).length
  const tag = `repeat-one xfade=${xfadeSec} ${loopFile}`
  check(`${tag}: track looped`, seekResets >= 1, `seek resets ${seekResets}`)
  check(`${tag}: seek kept moving while looping`, longestFreeze(loopSamples) < 1500,
    `longest freeze ${longestFreeze(loopSamples)} ms`)
  await setRepeat(page, "none")
  await next(page)
  await sleep(xfadeSec * 1000 + 1000)
  const st = await readState(page)
  check(`${tag}: after skip (and its fade) only the new song sounds`,
    st.songId === b.id && st.isPlaying && st.playingHowls === 1, JSON.stringify(st))
  await page.evaluate(() => window.__auroraTest.player.getState().stop())
  await sleep(500)
}

/** Repeat-one on a playlist entry trimmed to 3 s: it must keep looping at the trim. */
async function trimRepeatOne(ctx) {
  const { page, lib } = ctx
  const song = lib.get("len_20s.flac")
  const pl = await apiCall("POST", "/playlists", { name: `e2e trim ${Date.now()}` })
  const id = pl.data.id
  await apiCall("POST", `/playlists/${id}/songs`, { song_id: song.id })
  await apiCall("PATCH", `/playlists/${id}/songs/${song.id}/timing`, { start_time_ms: 0, end_time_ms: 3000 })
  const entry = (await apiCall("GET", `/playlists/${id}`)).data.songs[0]
  await setCrossfade(page, 0)
  await page.evaluate(() => window.__auroraTest.settings.setState({ respectTrims: true }))
  await setRepeat(page, "one")
  await playQueue(page, [entry])
  const samples = await sample(page, 11_000)
  const resets = samples.filter((s, i) => i > 0 && s.seek + 1 < samples[i - 1].seek).length
  const maxSeek = Math.max(...samples.map((s) => s.seek))
  check("trim repeat-one: looped at least twice", resets >= 2, `seek resets ${resets}`)
  check("trim repeat-one: never played past the trim", maxSeek < 4, `max seek ${maxSeek.toFixed(2)}`)
  check("trim repeat-one: seek kept moving", longestFreeze(samples) < 1500,
    `longest freeze ${longestFreeze(samples)} ms`)
  await apiCall("DELETE", `/playlists/${id}`)
}

/** Trim shows the song's waveform, and dragging its start is what gets saved. */
async function trimEditor({ page, lib }) {
  const name = `Trim ${Date.now()}`
  const { data } = await apiCall("POST", "/playlists", { name })
  const song = lib.get("len_45s.flac")
  await apiCall("POST", `/playlists/${data.id}/songs`, { song_id: song.id })
  await page.reload()
  await page.locator(".night-sidebar").getByText(name, { exact: true }).click()
  await page.locator("[data-scroll-main] tbody tr").first().click({ button: "right" })
  await page.getByRole("menuitem", { name: "Trim", exact: true }).click()
  const dialog = page.getByRole("dialog")
  const canvas = dialog.locator("canvas")
  await canvas.waitFor()
  await sleep(1000)
  // away from both handles, so only the waveform can be there
  const drawn = await canvas.evaluate((c) => {
    const { data } = c.getContext("2d").getImageData(c.width / 4, c.height / 2, c.width / 2, 1)
    return data.filter((v, i) => i % 4 === 3 && v > 0).length / (data.length / 4)
  })
  check("trim: the waveform is there", drawn > 0.5, `${Math.round(drawn * 100)} % of the middle`)
  const box = await canvas.boundingBox()
  await page.mouse.move(box.x + 2, box.y + box.height / 2)
  await page.mouse.down()
  // the hand leaves the picture on its way, and comes to rest below it
  await page.mouse.move(box.x + box.width / 5, box.y - 40, { steps: 5 })
  await page.mouse.move(box.x + box.width / 3, box.y + box.height + 30, { steps: 8 })
  await page.mouse.up()
  // the end by a finger, which lands beside the handle
  const finger = await page.context().newCDPSession(page)
  const touch = (type, x) => finger.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: box.y + box.height / 2 }] })
  await touch("touchStart", box.x + box.width - 20)
  for (const part of [0.9, 0.8, 0.7, 2 / 3]) await touch("touchMove", box.x + box.width * part).then(() => sleep(40))
  await touch("touchEnd")
  await dialog.getByRole("button", { name: /^Save/ }).click()
  await dialog.waitFor({ state: "hidden" })
  const [entry] = (await apiCall("GET", `/playlists/${data.id}`)).data.songs
  check("trim: the dragged start is saved", Math.abs(entry.start_time_ms - 15_000) <= 1000, `${entry.start_time_ms} ms`)
  check("trim: and the end a finger dragged", Math.abs(entry.end_time_ms - 30_000) <= 1000, `${entry.end_time_ms} ms`)
  await apiCall("DELETE", `/playlists/${data.id}`)
}

/** The song that was playing goes on from where Aurora was closed, in the bar and to the ear. */
async function queueRestorePlace({ page, lib }) {
  const { id } = lib.get("len_300s.flac")
  await page.evaluate((id) => {
    window.__auroraTest.player.getState().stop()
    // the place in the song is kept beside the queue, and counts more than the one in it
    localStorage.removeItem("aurora-queue-place-v1")
    localStorage.setItem("aurora-queue-v1", JSON.stringify({
      queueIds: [id], originalQueueIds: [], currentSongId: id, currentIndex: 0,
      seek: 120, repeatMode: "none", shuffle: false, queuePlaylistId: null,
    }))
  }, id)
  await page.reload()
  await page.waitForFunction((id) => window.__auroraTest?.player.getState().currentSong?.id === id, id, { timeout: 15_000 })
  await sleep(500)
  await page.keyboard.press("Space")
  await page.waitForFunction(() => window.Howler._howls.some((h) => h.playing()))
  await sleep(1500)
  const heard = await page.evaluate(() => window.Howler._howls.filter((h) => h.playing()).map((h) => h.seek()))
  const { seek } = await readState(page)
  check("queue restore: the song goes on where it was", heard.length === 1 && heard[0] > 120 && heard[0] < 125, heard.join())
  check("queue restore: and the bar says so", Math.abs(seek - heard[0]) < 1, `${seek} and ${heard[0]}`)
  await page.evaluate(() => window.__auroraTest.player.getState().stop())
}

/** A saved 250-song queue comes back whole after a reload (not just page 1). */
async function queueRestore250(ctx) {
  const { page } = ctx
  const existing = (await apiCall("GET", "/songs?limit=1000")).data.filter((s) => s.title.startsWith("e2e restore "))
  for (let i = existing.length; i < 250; i++) {
    const name = `e2e restore ${String(i).padStart(3, "0")}`
    // a song without a file would be left out of the queue
    await apiCall("POST", "/songs", { title: name, artist: "e2e", file_path: join(tmpdir(), `${name}.flac`) })
  }
  const songs = (await apiCall("GET", "/songs?limit=1000")).data
    .filter((s) => s.title.startsWith("e2e restore "))
    .sort((a, b) => a.title.localeCompare(b.title))
    .slice(0, 250)
  const ids = songs.map((s) => s.id).reverse() // an order no page would produce
  await page.evaluate((ids) => {
    localStorage.setItem("aurora-queue-v1", JSON.stringify({
      queueIds: ids, originalQueueIds: [], currentSongId: ids[180], currentIndex: 180,
      seek: 42, repeatMode: "none", shuffle: false, queuePlaylistId: null,
    }))
  }, ids)
  await page.reload()
  await page.waitForFunction(() => window.__auroraTest !== undefined)
  await page.waitForFunction(() => window.__auroraTest.player.getState().queue.length > 0, null, { timeout: 15_000 })
  const st = await page.evaluate(() => {
    const p = window.__auroraTest.player.getState()
    return { len: p.queue.length, idx: p.queueIndex, seek: p.seek, cur: p.currentSong?.id, ids: p.queue.map((s) => s.id) }
  })
  check("queue restore: all 250 songs back", st.len === 250, `len ${st.len}`)
  check("queue restore: order preserved", JSON.stringify(st.ids) === JSON.stringify(ids))
  check("queue restore: index and current song", st.idx === 180 && st.cur === ids[180], `idx ${st.idx} cur ${st.cur}`)
  check("queue restore: seek", Math.abs(st.seek - 42) < 0.5, `seek ${st.seek}`)
  await page.evaluate(() => localStorage.removeItem("aurora-queue-v1"))
  // there is nothing to play in them for the checks that follow
  for (const { id } of songs) await apiCall("DELETE", `/songs/${id}`)
}

/** The posts of one song as the server keeps them: one listen per start, with the most that was heard. */
function listensOf(plays, id) {
  const rows = new Map()
  for (const p of plays.filter((p) => p.songId === id)) {
    const { started_at, listened_ms } = JSON.parse(p.body)
    rows.set(started_at, Math.max(rows.get(started_at) ?? 0, listened_ms))
  }
  return [...rows.values()]
}
const playCount = async (id) => (await apiCall("GET", `/songs/${id}`)).data.play_count ?? 0

/** Plays are counted by the listen threshold, once, never on a skip. */
async function listenCount(ctx, xfadeSec) {
  const { page, lib, plays } = ctx
  const long = lib.get("tone_31s.flac")
  const short = lib.get("tone_16_44.flac")
  await setRepeat(page, "none")
  await setCrossfade(page, xfadeSec)
  plays.length = 0
  const before = [await playCount(long.id), await playCount(short.id)]
  await playQueue(page, [long, short])
  await sleep((long.duration + short.duration) * 1000 + 3000)
  const [heard, ...more] = listensOf(plays, long.id)
  check(`listen xfade=${xfadeSec}: 31 s track is one listen, of 15.5 s or more`, heard >= 15_500 && more.length === 0,
    JSON.stringify(listensOf(plays, long.id)))
  check(`listen xfade=${xfadeSec}: and is counted once`, (await playCount(long.id)) === before[0] + 1,
    `${before[0]} → ${await playCount(long.id)}`)
  check(`listen xfade=${xfadeSec}: 5 s track is in the history and never counted`,
    listensOf(plays, short.id).length === 1 && (await playCount(short.id)) === before[1], JSON.stringify(listensOf(plays, short.id)))
}

async function listenSkip(ctx) {
  const { page, lib, plays } = ctx
  const long = lib.get("len_300s.flac")
  const short = lib.get("tone_16_44.flac")
  await setRepeat(page, "none")
  await setCrossfade(page, 0)
  plays.length = 0
  const before = await playCount(long.id)
  await playQueue(page, [long, short])
  await sleep(5000)
  await next(page)
  await sleep(2000)
  await page.evaluate(() => window.__auroraTest.player.getState().stop())
  const [heard, ...more] = listensOf(plays, long.id)
  check("listen: a 300 s track skipped at 5 s is in the history with what was heard",
    heard >= 3000 && heard < 7000 && more.length === 0, JSON.stringify(listensOf(plays, long.id)))
  check("listen: and is not counted", (await playCount(long.id)) === before, `${before} → ${await playCount(long.id)}`)
}

/** A volume change during an equal-power crossfade must stick after the fade. */
async function eqVolume(ctx) {
  const { page, lib } = ctx
  const a = lib.get("len_20s.flac")
  const b = lib.get("tone_16_44.flac")
  await setRepeat(page, "none")
  await setCrossfade(page, 3, "equalpower")
  await page.evaluate(() => window.__auroraTest.player.getState().setVolume(1))
  await playQueue(page, [a, b])
  await page.waitForFunction(() => window.__auroraTest.player.getState().seek > 1)
  await skipAhead(page, 2) // the fade begins at 17.5 s
  await page.waitForFunction((id) => window.__auroraTest.player.getState().currentSong?.id === id,
    b.id, { timeout: 30_000 })
  await sleep(800) // inside the 3 s fade
  await page.evaluate(() => window.__auroraTest.player.getState().setVolume(0.3))
  await sleep(3500) // past the fade
  const vols = await page.evaluate(() =>
    (window.Howler?._howls ?? []).filter((h) => h.playing()).map((h) => h.volume()))
  check("equal-power: volume set mid-fade sticks", vols.length === 1 && Math.abs(vols[0] - 0.3) < 0.02,
    JSON.stringify(vols))
  await page.evaluate(() => window.__auroraTest.player.getState().stop())
}

/** "End of track" sleep timer with crossfade on: play to the real end, then stop. */
async function sleepEndOfTrack(ctx) {
  const { page, lib } = ctx
  const a = lib.get("tone_16_44.flac")
  const b = lib.get("tone.mp3")
  await setRepeat(page, "none")
  await setCrossfade(page, 3)
  await playQueue(page, [a, b])
  await page.evaluate(() => window.__auroraTest.player.getState().setSleepTimer({ mode: "end-of-track" }))
  const samples = await sample(page, a.duration * 1000 + 2500)
  const maxA = Math.max(...samples.filter((x) => x.songId === a.id).map((x) => x.seek))
  const final = samples[samples.length - 1]
  check("sleep end-of-track: the track played to its end", maxA >= a.duration - 0.8, `max seek ${maxA.toFixed(2)}`)
  check("sleep end-of-track: stopped on that track", final.songId === a.id && final.isPlaying === false,
    JSON.stringify(final))
  check("sleep end-of-track: timer cleared", await page.evaluate(() => window.__auroraTest.player.getState().sleepTimer === null))
}

/** A song from an add-on has no file, but it plays: the player bar must show it and obey. */
async function addonBar(ctx) {
  const { page, lib } = ctx
  const local = lib.get("len_20s.flac")
  const song = {
    ...local, id: 987654321, title: "From an add-on", source: "addon:org.example.catalog", file_path: null,
    file_format: "flac",
  }
  const resolve = `**/api/songs/${song.id}/resolve`
  const url = `${API}/api/songs/${local.id}/stream${TOKEN ? `?token=${TOKEN}` : ""}`
  await page.route(resolve, (route) => route.fulfill({
    headers: { "Access-Control-Allow-Origin": "*" },
    json: { data: { type: "stream", url }, meta: {}, message: "ok" },
  }))
  await setRepeat(page, "none")
  await setCrossfade(page, 0)
  await playQueue(page, [song, local])
  await sleep(2500)
  const playing = await readState(page)
  check("add-on song: plays", playing.songId === song.id && playing.seek > 0.5, JSON.stringify(playing))
  check("add-on song: its title is in the bar",
    (await page.getByText(song.title, { exact: true }).filter({ visible: true }).count()) === 1)
  check("add-on song: the bar does not say nothing is playing",
    (await page.getByText("Nothing playing").filter({ visible: true }).count()) === 0)
  for (const [role, name] of [["button", "Previous"], ["button", "Next"], ["slider", "Seek"], ["button", "Open queue"]]) {
    check(`add-on song: ${name} works`, await page.getByRole(role, { name, exact: true }).first().isEnabled())
  }
  await page.getByRole("button", { name: "Pause", exact: true }).first().click({ timeout: 2000 }).catch(() => {})
  await sleep(300)
  check("add-on song: Pause pauses it", (await readState(page)).isPlaying === false)
  await page.unroute(resolve)
}

/** A, A, B left alone: the second A plays from the start, counts, and B follows. */
async function sameSongNaturalEnd(ctx, xfadeSec, file) {
  const { page, lib, plays } = ctx
  const a = lib.get(file)
  const b = lib.get("tone_16_44.flac")
  await setRepeat(page, "none")
  await setCrossfade(page, xfadeSec)
  plays.length = 0
  const before = await playCount(a.id)
  await playQueue(page, [a, a, b])
  const samples = await sample(page, (a.duration * 2 + b.duration) * 1000 + 4000)
  const second = samples.filter((s) => s.queueIndex === 1).map((s) => s.seek)
  const tag = `same song twice xfade=${xfadeSec}`
  check(`${tag}: second copy starts at 0 and plays to its end`,
    Math.min(...second) < 1 && Math.max(...second) >= a.duration - xfadeSec - 1,
    `seek ${Math.min(...second).toFixed(2)}..${Math.max(...second).toFixed(2)} of ${a.duration.toFixed(2)}`)
  const final = samples[samples.length - 1]
  check(`${tag}: B followed and the queue ended`,
    final.songId === b.id && final.queueIndex === 2 && !final.isPlaying && final.playingHowls === 0,
    JSON.stringify(final))
  // a shorter song counts by another rule, which the unit tests have
  if (a.duration > 30) check(`${tag}: each copy counts as its own listen`,
    listensOf(plays, a.id).length === 2 && (await playCount(a.id)) === before + 2,
    `${JSON.stringify(listensOf(plays, a.id))}, ${before} → ${await playCount(a.id)}`)
  const maxHowls = Math.max(...samples.map((s) => s.playingHowls))
  check(`${tag}: never more than two sounds at once`, maxHowls <= 2, `max ${maxHowls}`)
}

/** Next from A to the A behind it restarts it, and it still hands over to B. */
async function sameSongNext(ctx, xfadeSec) {
  const { page, lib } = ctx
  const a = lib.get("len_20s.flac")
  const b = lib.get("tone_16_44.flac")
  await setRepeat(page, "none")
  await setCrossfade(page, xfadeSec)
  await playQueue(page, [a, a, b])
  await sleep(6000)
  await next(page)
  const early = await sample(page, xfadeSec * 1000 + 1500)
  const st = early[early.length - 1]
  const tag = `same song twice, Next, xfade=${xfadeSec}`
  check(`${tag}: the second copy plays from the start, alone`,
    st.queueIndex === 1 && st.seek > 0.3 && st.seek < xfadeSec + 3 && st.playingHowls === 1, JSON.stringify(st))
  check(`${tag}: never more than two sounds at once`, early.every((s) => s.playingHowls <= 2))
  const rest = await sample(page, (a.duration + b.duration) * 1000)
  const final = rest[rest.length - 1]
  check(`${tag}: B followed`, final.songId === b.id && final.queueIndex === 2, JSON.stringify(final))
  await page.evaluate(() => window.__auroraTest.player.getState().stop())
}

async function sameSongSleep(ctx) {
  const { page, lib } = ctx
  const a = lib.get("tone_16_44.flac")
  await setRepeat(page, "none")
  await setCrossfade(page, 3)
  await playQueue(page, [a, a])
  await page.evaluate(() => window.__auroraTest.player.getState().setSleepTimer({ mode: "end-of-track" }))
  await sleep(a.duration * 1000 + 2500)
  const st = await readState(page)
  check("same song twice: end-of-track sleep timer stops on the first copy",
    st.queueIndex === 0 && !st.isPlaying && st.playingHowls === 0, JSON.stringify(st))
}

/** Next while an add-on song is still resolving: its late failure must not skip the second copy. */
async function sameSongAddon(ctx) {
  const { page, lib } = ctx
  const local = lib.get("len_20s.flac")
  const song = {
    ...local, id: 987654322, title: "Twice from an add-on", source: "addon:org.example.catalog", file_path: null,
    file_format: "flac",
  }
  const resolve = `**/api/songs/${song.id}/resolve`
  const url = `${API}/api/songs/${local.id}/stream${TOKEN ? `?token=${TOKEN}` : ""}`
  let calls = 0
  await page.route(resolve, async (route) => {
    const call = ++calls
    await sleep(call === 1 ? 1500 : 200)
    if (call === 1) return route.fulfill({ status: 500, headers: { "Access-Control-Allow-Origin": "*" } })
    await route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      json: { data: { type: "stream", url }, meta: {}, message: "ok" },
    })
  })
  await setRepeat(page, "none")
  await setCrossfade(page, 0)
  await playQueue(page, [song, song])
  await sleep(300)
  await next(page)
  await sleep(4000)
  const st = await readState(page)
  check("same add-on song twice: the skipped copy's late failure leaves the second playing",
    st.queueIndex === 1 && st.isPlaying && st.seek > 0.5 && st.playingHowls === 1, JSON.stringify(st))
  await page.evaluate(() => window.__auroraTest.player.getState().stop())
  await page.unroute(resolve)
}

/** Six songs with genres of their own, so that the Mix screen has something to pick. */
async function genreLibrary() {
  const folder = mkdtempSync(join(tmpdir(), "aurora-e2e-mix-"))
  const made = [["E2eRock", "One"], ["E2eRock", "One"], ["E2eRock", "One"], ["E2ePop", "Two"], ["E2ePop", "Two"], ["E2eJazz", "Three"]]
  made.forEach(([genre, album], i) => {
    execFileSync("ffmpeg", [
      "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=${300 + i * 50}:duration=30`,
      "-metadata", `title=e2e mix ${i + 1}`, "-metadata", "artist=e2e mix", "-metadata", `album=E2e ${album}`,
      "-metadata", `track=${i + 1}`, "-metadata", `genre=${genre}`, join(folder, `mix${i + 1}.flac`),
    ])
  })
  await apiCall("POST", "/scan", { folder_path: folder })
}

/** The Mix screen: filters, both ways of pressing play, saving, and the typed query. */
async function mix(ctx) {
  const { page } = ctx
  await genreLibrary()
  await page.reload()
  await page.waitForSelector(".mix-hit")
  const playing = () => page.evaluate(() => {
    const p = window.__auroraTest.player.getState()
    return { title: p.currentSong?.title, album: p.currentSong?.album, queue: p.queue.map((s) => s.title).sort(), isPlaying: p.isPlaying }
  })
  const pick = async (value, how = ".mix-value") => {
    await page.locator('[data-filter="genre"]').click()
    const row = page.locator(".mix-panel li").filter({ hasText: value })
    await row.locator(how).click()
    await page.keyboard.press("Escape")
  }
  const count = () => page.locator(".mix-count").textContent()

  await pick("E2eRock")
  check("mix: picking a genre narrows the wall", (await count()).startsWith("3 songs"), await count())
  // the view's Play: a queue restored from the scenario before gives the player bar a Play of its own
  await page.locator("[data-scroll-main]").getByRole("button", { name: "Play", exact: true }).click()
  await page.waitForFunction(() => window.__auroraTest.player.getState().currentSong?.title.startsWith("e2e mix"))
  let now = await playing()
  check("mix: Play queues the picked songs", now.queue.join() === "e2e mix 1,e2e mix 2,e2e mix 3" && now.isPlaying, now.queue.join())

  await pick("E2ePop")
  await page.getByRole("button", { name: /^Play E2e Two/ }).click()
  await page.waitForFunction(() => window.__auroraTest.player.getState().currentSong?.album === "E2e Two")
  // the pressed album starts, the rest of the mix joins the queue behind it
  await page.waitForFunction(() => window.__auroraTest.player.getState().queue.length > 2, null, { timeout: 5000 }).catch(() => {})
  now = await playing()
  check("mix: pressing a cover starts that album within the mix", now.queue.length === 5 && now.isPlaying, `${now.title}, ${now.queue.length} queued`)

  await page.locator(".mix-clear").click()
  const all = parseInt((await count()).replace(/\D/g, " "), 10)
  await pick("E2eJazz", ".mix-not")
  check("mix: leaving a value out removes its song", parseInt((await count()).replace(/\D/g, " "), 10) === all - 1, await count())

  await page.locator(".mix-clear").click()
  await pick("E2eRock")
  const sentence = await page.locator("h1").textContent()
  await page.getByRole("button", { name: "Save mix" }).click()
  await page.getByPlaceholder("My smart playlist").fill("e2e saved mix")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await page.getByRole("dialog").waitFor({ state: "hidden" })
  await page.locator(".night-sidebar").getByText("e2e saved mix").click()
  await page.getByRole("button", { name: "Edit in Mix" }).waitFor()
  await page.locator(".night-main tbody tr").filter({ hasText: "e2e mix 3" }).waitFor()
  const rows = await page.locator(".night-main tbody tr").filter({ hasText: "e2e mix" }).count()
  check("mix: the saved mix opens from the sidebar with its songs", rows === 3, `${rows} rows`)

  await page.locator(".night-sidebar").getByRole("button", { name: "Mix", exact: true }).click()
  await page.getByRole("button", { name: "Spell it out" }).click()
  const query = await page.locator('.mix-query-bar input[type="text"]').inputValue()
  check("mix: the typed query holds the picks", query === 'genre:"E2eRock"', query)
  await page.getByRole("button", { name: "Back to covers" }).click()
  await page.waitForSelector(".mix-hit")
  const back = await page.locator("h1").textContent()
  check("mix: coming back from the typed query keeps the picks", back === sentence, back)

  // the label by a resting pointer goes with its cover
  await page.locator(".mix-clear").click()
  await page.locator(".mix-hit").first().hover()
  const tip = page.locator(".mix-tip")
  await tip.waitFor()
  await page.locator(".mix .view-search input").focus()
  await page.keyboard.type("nothing has this name")
  await sleep(600)
  check("mix: a filter that takes a cover away takes its name too", (await tip.count()) === 0, `${await tip.count()}`)
  await page.locator(".mix-clear").click()
}

/** A list of 12 000 songs draws only the rows near the view, all the way down and back. */
async function longList({ page }) {
  const pl = await apiCall("POST", "/playlists", { name: "e2e long list" })
  const id = pl.data.id
  const songs = Array.from({ length: 12_000 }, (_, i) => ({
    id: 1_000_000 + i, title: `long ${String(i).padStart(5, "0")}`, artist: "e2e", album: "", duration: 60,
    file_path: `/nowhere/${i}.flac`, source: "local_scan", tags: [], position: i,
  }))
  const url = `**/api/playlists/${id}`
  await page.route(url, async (route) => {
    if (route.request().method() !== "GET") return route.continue()
    const res = await route.fetch()
    const body = await res.json()
    await route.fulfill({ response: res, json: { ...body, data: { ...body.data, songs } } })
  })
  await page.reload()
  await page.waitForFunction(() => window.__auroraTest !== undefined)
  await page.locator(".night-sidebar").getByText("e2e long list").click()
  const rows = page.locator(".night-main tbody tr:not([aria-hidden])")
  await rows.filter({ hasText: "long 00000" }).waitFor()
  const scrollTo = async (part) => {
    await page.evaluate((part) => {
      const view = document.querySelector("[data-scroll-main]")
      view.scrollTop = (view.scrollHeight - view.clientHeight) * part
    }, part)
    await sleep(250)
    return rows.count()
  }
  let most = await rows.count()
  for (const part of [0.1, 0.35, 0.6, 0.85]) most = Math.max(most, await scrollTo(part))
  most = Math.max(most, await scrollTo(1))
  check("long list: the last song is reached", await rows.filter({ hasText: "long 11999" }).count() === 1)
  most = Math.max(most, await scrollTo(0.5), await scrollTo(0))
  check("long list: and the first again", await rows.filter({ hasText: "long 00000" }).count() === 1)
  check("long list: at most 60 rows in the page", most > 0 && most <= 60, `most ${most}`)
  await page.unroute(url)
  await apiCall("DELETE", `/playlists/${id}`)
}

/** An empty library shows the welcome screen, and the first scan ends in Mix. */
async function firstScan({ page }) {
  let scanned = false
  const onRequest = (req) => { if (req.url().includes("/api/scan/stream")) scanned = true }
  page.on("request", onRequest)
  // the library looks empty until something has been scanned
  const url = /\/api\/songs\?/
  await page.route(url, (route) => (scanned ? route.continue() : route.fulfill({ json: { data: [], meta: { total: 0 } } })))
  await page.addInitScript(() => {
    if (sessionStorage.getItem("e2e-first-run")) localStorage.removeItem("aurora-welcome-dismissed")
  })
  await page.evaluate(() => sessionStorage.setItem("e2e-first-run", "1"))
  await page.reload()
  await page.getByRole("button", { name: /^Your music folder/ }).click()
  const dialog = page.getByRole("dialog")
  await dialog.locator('input[type="text"]').first().fill(AUDIO_DIR)
  await dialog.getByRole("button", { name: "Add", exact: true }).click()
  // the page itself shows how the import goes, and leaves for Mix when all covers are in
  await dialog.waitFor({ state: "hidden" })
  await page.locator(".mix-hit").first().waitFor({ timeout: 60_000 })
  check("first scan: ends in Mix", await page.locator(".night-main .mix").count() === 1)
  await page.evaluate(() => sessionStorage.removeItem("e2e-first-run"))
  page.off("request", onRequest)
  await page.unroute(url)
}

/** A first start without any music: a song is typed, yt-dlp is installed by one press, and the song plays. */
async function firstSong({ page }) {
  const youtube = await fakeYouTube(8013)
  const empty = /\/api\/songs\?/
  const look = "**/api/playlists/look/link"
  const title = () => page.evaluate(() => window.__auroraTest.player.getState().currentSong?.title)
  try {
    youtube.remove()
    await page.route(empty, (route) => route.fulfill({ json: { data: [], meta: { total: 0 } } }))
    await page.addInitScript(() => {
      if (sessionStorage.getItem("e2e-first-run")) localStorage.removeItem("aurora-welcome-dismissed")
    })
    await page.evaluate(() => sessionStorage.setItem("e2e-first-run", "1"))
    await page.reload()
    const field = page.getByLabel("What do you want to hear?")
    await field.waitFor()
    await sleep(1500)
    const boxes = [await page.locator(".first-field").boundingBox(), ...(await Promise.all((await page.locator(".first-ways button").all()).map((b) => b.boundingBox())))]
    const { width, height } = page.viewportSize()
    check("first song: the field and the three other ways under it are whole in the window",
      boxes.length === 4 && boxes.every((b) => b.x >= 0 && b.x + b.width <= width && b.y + b.height <= height) && boxes.slice(1).every((b) => b.y >= boxes[0].y + boxes[0].height), JSON.stringify(boxes))
    await field.fill("tide")
    await field.press("Enter")
    const install = page.getByRole("button", { name: "Install yt-dlp" })
    await install.waitFor()
    check("first song: nothing is installed before the press", youtube.asked().length === 0 && !(await apiCall("GET", "/addons")).data.find((a) => a.built_in).ready)
    await install.click()
    for (let i = 0; i < 150 && !((await title()) && (await readState(page)).seek > 0.3); i++) await sleep(100)
    check("first song: after one press it plays", (await title()) === "Paper Lanterns Tide" && (await readState(page)).seek > 0.3, `${await title()}`)
    const follow = () => page.evaluate(() => window.__auroraTest.player.getState().queue.slice(1, 3).map((s) => s.title).join())
    for (let i = 0; i < 50 && !(await follow()); i++) await sleep(100)
    check("first song: similar ones follow it", (await follow()).startsWith("Slow Harbour,"), await follow())
    check("first song: on the song page", await page.evaluate(() => document.documentElement.hasAttribute("data-night-now")))
    const heard = async () => (await apiCall("GET", "/history?limit=5")).data.find((play) => play.song.title === "Paper Lanterns Tide")?.song
    for (let i = 0; i < 80 && !(await heard()); i++) await sleep(100)
    check("first song: it is in the history, and not in the library", (await heard())?.guest === true && (await apiCall("GET", "/songs?search=Paper%20Lanterns%20Tide")).meta.total === 0)
    await page.evaluate(() => window.__auroraTest.player.getState().stop())
    await playQueue(page, [await heard()])
    for (let i = 0; i < 100 && !((await readState(page)).seek > 0.3); i++) await sleep(100)
    check("first song: from the history it plays again", (await title()) === "Paper Lanterns Tide" && (await readState(page)).seek > 0.3, JSON.stringify(await readState(page)).slice(0, 200))
    await page.evaluate(() => window.__auroraTest.player.getState().stop())

    // the same with a playlist from elsewhere
    const name = `First list ${Date.now()}`
    const songs = [{ title: "Slow Harbour", artist: "Marlo Finch", album: null, duration: 45, isrc: null }]
    await page.route(look, (route) => route.fulfill({ json: { data: { service: "Spotify", lists: [{ name, songs, here: 0, name_taken: false, cut: null }] } } }))
    await page.reload()
    await page.getByRole("button", { name: /^Bring a playlist/ }).click()
    const link = page.getByRole("textbox", { name: "Link to a playlist" })
    await link.fill("https://open.spotify.com/playlist/abc")
    await link.press("Enter")
    await page.getByRole("button", { name: "Bring in this playlist" }).click()
    await page.locator(".night-main").getByRole("heading", { name }).waitFor()
    check("first song: a playlist that is brought in opens", true)
    const made = (await apiCall("GET", "/playlists")).data.find((l) => l.name === name)
    await apiCall("DELETE", `/playlists/${made.id}`)
  } finally {
    await page.unroute(look)
    await page.evaluate(() => sessionStorage.removeItem("e2e-first-run"))
    await page.unroute(empty)
    await apiCall("PATCH", "/addons/aurora.youtube", { enabled: false }).catch(() => {})
    await youtube.end()
  }
}

/** With the queue open, the player bar works as before; Escape closes the queue. */
async function queueBeside({ page, lib }) {
  const songs = [lib.get("len_20s.flac"), lib.get("tone_16_44.flac")]
  await setCrossfade(page, 0)
  await setRepeat(page, "none")
  await playQueue(page, songs)
  await page.getByRole("button", { name: "Open queue" }).click()
  const panel = page.locator("[data-side-panel]")
  await panel.waitFor()
  await page.getByRole("button", { name: "Next", exact: true }).click({ timeout: 3000 })
  await sleep(500)
  const state = await readState(page)
  check("queue open: Next works", state.songId === songs[1].id, `song ${state.songId}`)
  await page.getByRole("button", { name: "Pause", exact: true }).click({ timeout: 3000 })
  await sleep(300)
  check("queue open: Pause works", (await readState(page)).isPlaying === false)
  check("queue open: it stays open", await panel.count() === 1)
  await page.keyboard.press("Escape")
  await panel.waitFor({ state: "detached", timeout: 3000 })
  check("queue open: Escape closes it", await panel.count() === 0)
}

/** Picking filters moves the wall by one line at most, and only for a sentence that does not fit its line; the sort
 *  buttons never part from their line. */
async function mixHeaderStill({ page }) {
  const before = page.viewportSize()
  const have = (await apiCall("GET", "/songs?limit=1000")).data.filter((s) => s.title.startsWith("e2e row ")).length
  for (let i = have; i < 12; i++) {
    await apiCall("POST", "/songs", { title: `e2e row ${i}`, artist: `E2e Row Artist With A Long Name ${i}` })
  }
  const measure = () => page.evaluate(() => {
    const h1 = document.querySelector(".mix-head h1")
    const box = h1.getBoundingClientRect()
    const seen = [...h1.querySelectorAll(".mix-token")].filter((t) => t.getBoundingClientRect().bottom <= box.bottom + 1)
    return {
      head: Math.round(document.querySelector(".mix-head").getBoundingClientRect().height),
      sort: Math.round(document.querySelector(".mix-seg").getBoundingClientRect().top),
      two: h1.hasAttribute("data-two"),
      names: h1.querySelectorAll(".mix-token").length,
      seen: seen.length,
    }
  })
  for (const width of [1100, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    await page.reload()
    await page.locator(".night-sidebar").getByRole("button", { name: "Mix", exact: true }).click()
    await page.locator(".mix-hit").first().waitFor()
    await sleep(500)
    const empty = await measure()
    await page.locator('[data-filter="artist"]').click()
    const values = page.locator(".mix-panel li")
    await values.first().waitFor()
    // where the filters stand, frame by frame
    await page.evaluate(() => {
      window.__rows = []
      const look = () => {
        const row = document.querySelector(".mix-filters")
        if (!row || !window.__rows) return
        window.__rows.push(Math.round(row.getBoundingClientRect().top))
        requestAnimationFrame(look)
      }
      look()
    })
    const filtersAt = () => page.evaluate(() => Math.round(document.querySelector(".mix-filters").getBoundingClientRect().top))
    const stood = await filtersAt()
    const seen = []
    let two
    for (let i = 0; i < 11; i++) {
      await values.nth(i).locator("button").first().click()
      await sleep(350)
      seen.push(await measure())
      if (i === 1) two = seen.at(-1)
    }
    const rows = await page.evaluate(() => {
      const all = window.__rows
      window.__rows = null
      return all
    })
    await page.keyboard.press("Escape")
    const grown = seen.at(-1).head - empty.head
    check(`mix header at ${width}: the sentence takes a second line and no third`,
      grown > 20 && grown <= 45 && seen.every((m) => m.head - empty.head === (m.two ? grown : 0)), JSON.stringify([empty.head, ...seen.map((m) => m.head)]))
    check(`mix header at ${width}: the filters go along with it`, seen.every((m) => m.sort - empty.sort === m.head - empty.head),
      JSON.stringify([empty.sort, ...seen.map((m) => m.sort)]))
    check(`mix header at ${width}: two names can be read to their end`, two.seen === 2 && two.names === 2, JSON.stringify(two))
    const between = rows.filter((y) => y > stood + 1 && y < stood + grown - 1).length
    // a jump has none; how many there are is the speed of the machine
    check(`mix header at ${width}: it makes room by degrees`, between >= 1, `${between} frames on the way`)
    await page.locator(".mix-clear").click()
    await sleep(400)
    const cleared = await measure()
    check(`mix header at ${width}: cleared, all is back`, cleared.head === empty.head && cleared.sort === empty.sort, JSON.stringify([empty, cleared]))
  }
  // two names of the usual length are read to their end in the window the app opens in
  const names = ["Claude Debussy", "Maurice Ravel"]
  const known = (await apiCall("GET", "/songs?limit=1000")).data
  for (const artist of names) {
    if (!known.some((s) => s.artist === artist)) await apiCall("POST", "/songs", { title: `e2e by ${artist}`, artist })
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.reload()
  await page.locator(".night-sidebar").getByRole("button", { name: "Mix", exact: true }).click()
  await page.locator(".mix-hit").first().waitFor()
  await page.locator('[data-filter="artist"]').click()
  for (const artist of names) {
    await page.locator(".mix-panel input").first().fill(artist)
    await page.locator(".mix-panel li").filter({ hasText: artist }).locator("button").first().click()
  }
  await page.keyboard.press("Escape")
  await sleep(500)
  const [height, all] = await page.locator(".mix-head h1").evaluate((h1) => [h1.clientHeight, h1.scrollHeight])
  check("mix header at 1280: \"Claude Debussy or Maurice Ravel\" is whole in two lines", all <= height + 1, `${all} in ${height}`)
  await page.locator(".mix-clear").click()
  await page.setViewportSize(before)
}

/** The shortcuts, pressed as a keyboard sends them: on a US layout, and `?` also as a German one does. */
async function shortcuts({ page, lib }) {
  const songs = [lib.get("len_20s.flac"), lib.get("tone.mp3")]
  await setCrossfade(page, 0)
  await setRepeat(page, "none")
  await playQueue(page, songs)
  await sleep(1000)
  const overview = page.getByRole("dialog").filter({ hasText: "Keyboard Shortcuts" })
  const opens = async () => overview.waitFor({ timeout: 2000 }).then(() => true, () => false)
  const shut = async () => {
    await page.keyboard.press("Escape")
    await overview.waitFor({ state: "detached", timeout: 3000 }).catch(() => {})
  }

  await page.keyboard.press("Shift+?")
  check("shortcuts: ? with Shift opens the overview (US)", await opens())
  await shut()
  const cdp = await page.context().newCDPSession(page)
  const german = { key: "?", code: "Minus", windowsVirtualKeyCode: 219, modifiers: 8 }
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", text: "?", ...german })
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...german })
  check("shortcuts: Shift+ß opens the overview (German)", await opens())
  await shut()

  const before = await readState(page)
  await page.keyboard.press("ArrowRight")
  await sleep(300)
  const after = await readState(page)
  check("shortcuts: → seeks 5 s on in the same song",
    after.songId === before.songId && after.seek - before.seek > 4, `${before.seek} → ${after.seek}`)
  await page.keyboard.press("ArrowLeft")
  await sleep(300)
  const back = await readState(page)
  check("shortcuts: ← seeks 5 s back", back.songId === before.songId && back.seek < after.seek - 3, `${after.seek} → ${back.seek}`)
  await page.keyboard.press("n")
  await sleep(500)
  check("shortcuts: N plays the next song", (await readState(page)).songId === songs[1].id)

  await page.keyboard.press("Control+Shift+F")
  await sleep(500)
  const full = await page.evaluate(() => document.fullscreenElement !== null)
  check("shortcuts: Ctrl+Shift+F goes fullscreen", full)
  if (full) await page.evaluate(() => document.exitFullscreen())
}

/** Play, Shuffle and a pressed row take the whole list, not only the page on screen. */
async function wholeList({ page }) {
  // the first page holds two songs, and the next one never comes
  await page.route(/\/api\/songs\?limit=/, async (route) => {
    if (!route.request().url().includes("offset=0")) return
    const response = await route.fetch()
    const body = await response.json()
    await route.fulfill({ response, json: { ...body, data: body.data.slice(0, 2) } })
  })
  const playable = (await apiCall("GET", "/songs?limit=1000")).data.filter((s) => s.file_path).length
  await setCrossfade(page, 0)
  const queued = () => page.evaluate(() => new Set(window.__auroraTest.player.getState().queue.map((s) => s.id)).size)
  const main = page.locator("[data-scroll-main]")
  for (const view of ["All Songs", "Recently Added"]) {
    for (const press of ["Play", "Shuffle", "a row"]) {
      await page.reload()
      await page.locator(".night-sidebar").getByRole("button", { name: view, exact: true }).click()
      await main.locator("tbody tr").nth(1).waitFor()
      await sleep(600)
      if (press === "a row") await main.locator("tbody tr").nth(1).click()
      else await main.getByRole("button", { name: press === "Play" ? /^Play/ : /^Shuffle/ }).first().click()
      await sleep(1500)
      const n = await queued()
      check(`whole list: ${view}, ${press}`, n === playable, `${n} of ${playable} queued`)
    }
  }
  await page.unroute(/\/api\/songs\?limit=/)
}

/** What of a page's head lies under the side panel. */
/** Opens or closes the song page: its button lies under the whole bar, so it is pressed where the cover is. */
const pressBar = (page, what) =>
  page.getByRole("button", { name: `${what} Now Playing` }).click({ position: { x: 40, y: 36 } })

const underPanel = (page) => page.evaluate(() => {
  const edge = document.querySelector("[data-side-panel]").getBoundingClientRect().left
  const all = [...document.querySelectorAll("[data-scroll-main] :is(header, .mix-filters) :is(button, input)")]
  return all.filter((e) => e.offsetWidth && e.getBoundingClientRect().right > edge).map((e) => e.innerText || e.getAttribute("aria-label") || e.placeholder)
})

/** The queue and lyrics panels lie over the page, which does not move. Only the head's buttons make way, in a wide
 *  window, so that they can be reached. */
async function panelRoom({ page, lib }) {
  const before = page.viewportSize()
  await setCrossfade(page, 0)
  for (let i = (await apiCall("GET", "/songs?limit=1000")).data.filter((s) => s.title.startsWith("e2e room ")).length; i < 30; i++) {
    await apiCall("POST", "/songs", { title: `e2e room ${i}`, artist: "E2e Room" })
  }
  const main = page.locator("[data-scroll-main]")
  /** The buttons and the field that can be seen in the page's head, and where they stand. */
  const inHead = () => page.evaluate(() => [...document.querySelectorAll("[data-scroll-main] :is(header, .mix-filters) :is(button, input)")]
    .filter((e) => e.offsetWidth)
    .map((e) => `${e.getAttribute("aria-label") || e.innerText || e.placeholder} ${Math.round(e.getBoundingClientRect().x)}`).join(", "))
  const boxes = () => page.evaluate(() => {
    const view = document.querySelector("[data-scroll-main]")
    const what = [view, ...view.querySelectorAll("thead th, tbody tr, .mix-hit")]
    return `${view.scrollTop} ` + what.map((e) => {
      const r = e.getBoundingClientRect()
      return `${r.x},${r.y},${r.width}`
    }).join(";")
  })
  for (const width of [1440, 1280, 1000]) {
    await page.setViewportSize({ width, height: 800 })
    await page.reload()
    await page.locator(".night-sidebar").getByRole("button", { name: "All Songs", exact: true }).click()
    await playQueue(page, [lib.get("len_20s.flac"), lib.get("tone_16_44.flac")])
    for (const view of ["All Songs", "Folders", "Mix", "Albums"]) {
      await page.locator(".night-sidebar").getByRole("button", { name: view, exact: true }).click()
      await main.locator(view === "All Songs" || view === "Folders" ? "tbody tr" : ".mix-hit").first().waitFor()
      if (view === "All Songs") await main.evaluate((el) => (el.scrollTop = 300))
      await sleep(800)
      const stood = await boxes()
      const held = await inHead()
      for (const name of ["Open queue", "Open lyrics"]) {
        await page.getByRole("button", { name }).click()
        await sleep(500)
        if (width >= 1100) {
          const under = await underPanel(page)
          check(`panel at ${width}, ${view}, ${name}: no button of the head lies under it`, under.length === 0, under.join(", "))
        }
        check(`panel at ${width}, ${view}, ${name}: nothing under it moves`, (await boxes()) === stood)
        await page.keyboard.press("Escape")
        await sleep(400)
        check(`panel at ${width}, ${view}, ${name}: nothing moves on closing`, (await boxes()) === stood)
        const holds = await inHead()
        check(`panel at ${width}, ${view}, ${name}: the head holds what it held before`, holds === held, `${held} | ${holds}`)
      }
    }
  }
  // the search field takes the room the buttons leave, also on a page whose name is long
  const long = (await apiCall("POST", "/playlists", { name: "E2E a playlist with a name that is longer than its line can be" })).data
  try {
    for (const name of ["len_20s.flac", "len_45s.flac"]) await apiCall("POST", `/playlists/${long.id}/songs`, { song_id: lib.get(name).id })
    for (const [width, view, least] of [[1440, "All Songs", 280], [1100, "All Songs", 120], [1440, long.name, 100], [1280, long.name, 100]]) {
      await page.setViewportSize({ width, height: 800 })
      await page.reload()
      await playQueue(page, [lib.get("len_20s.flac")])
      await page.locator(".night-sidebar").getByRole("button", { name: view, exact: view !== long.name }).first().click()
      await main.locator("header h1").filter({ hasText: view }).waitFor()
      await page.getByRole("button", { name: "Open queue" }).click()
      await sleep(500)
      const under = await underPanel(page)
      const field = await main.locator("header .view-search").boundingBox()
      check(`panel at ${width}, ${view}: the head has room for what it holds`, under.length === 0 && field.width >= least, `${field.width}, under it: ${under.join(", ")}`)
    }
  } finally {
    await apiCall("DELETE", `/playlists/${long.id}`)
  }
  await page.setViewportSize(before)
}

/** A user who scrolls while the list is on its way to the song that began keeps their place, also when a panel
    then moves the list. */
async function scrollLetsGo({ page, lib }) {
  const before = page.viewportSize()
  await setCrossfade(page, 0)
  for (let i = (await apiCall("GET", "/songs?limit=1000")).data.filter((s) => s.title.startsWith("e2e room ")).length; i < 30; i++) {
    await apiCall("POST", "/songs", { title: `e2e room ${i}`, artist: "E2e Room" })
  }
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.reload()
  await page.locator(".night-sidebar").getByRole("button", { name: "All Songs", exact: true }).click()
  const main = page.locator("[data-scroll-main]")
  await main.locator("tbody tr").first().waitFor()
  await sleep(800)
  const inSight = async (song) => {
    await playQueue(page, [song])
    await sleep(900)
    return page.evaluate(() => {
      const view = document.querySelector("[data-scroll-main]").getBoundingClientRect()
      const row = document.querySelector("tr .aurora-eq")?.closest("tr")?.getBoundingClientRect()
      return { row: row && [Math.round(row.top), Math.round(row.bottom)], from: Math.round(document.querySelector("thead th").getBoundingClientRect().bottom), to: Math.round(view.bottom) }
    })
  }
  const far = await inSight(lib.get("tone.wav"))
  check("a song far down the list is brought into sight when it plays", !!far.row && far.row[0] >= far.from && far.row[1] <= far.to, JSON.stringify(far))
  // far down by title, so the list sets off towards it
  await playQueue(page, [lib.get("len_20s.flac")])
  await sleep(150)
  await main.evaluate((el) => (el.scrollTop = 0))
  await sleep(500)
  await page.getByRole("button", { name: "Open queue" }).click()
  await sleep(800)
  const at = await main.evaluate((el) => el.scrollTop)
  check("a list the user scrolled away from the song stays there when a panel opens", at === 0, `scrollTop ${at}`)
  await page.keyboard.press("Escape")
  await page.setViewportSize(before)
}

/** "Edit details": one song while it plays, several at once, Undo, the album wall, and back to the file's words. */
/** The details of a song show its sound, and say that a FLAC was an MP3 before. */
async function soundPicture({ page }) {
  const dir = mkdtempSync(join(tmpdir(), "aurora-e2e-sound-"))
  const ffmpeg = (...args) => execFileSync("ffmpeg", ["-loglevel", "error", ...args])
  const named = (title) => ["-metadata", `title=${title}`, "-metadata", "artist=E2e Sound"]
  const [real, mp3, fake] = ["real.flac", "was.mp3", "fake.flac"].map((name) => join(dir, name))
  // a beat under a hiss, louder and softer as music is
  ffmpeg("-f", "lavfi", "-i", "anoisesrc=c=pink:d=20:r=44100:a=0.4:seed=3", "-af", "tremolo=f=2:d=0.9,lowpass=f=19000:p=1", "-sample_fmt", "s16", "-ac", "2", ...named("E2e sound real"), real)
  ffmpeg("-i", real, "-b:a", "128k", mp3)
  ffmpeg("-i", mp3, ...named("E2e sound fake"), fake)
  rmSync(mp3)
  await apiCall("POST", "/scan", { folder_path: dir })
  const dialog = page.getByRole("dialog")
  const look = async (title) => {
    await page.reload()
    await page.locator(".night-sidebar").getByRole("button", { name: "All Songs", exact: true }).click()
    await page.getByPlaceholder(/^Search titles/).fill(title)
    await page.locator("[data-scroll-main] tbody tr").filter({ hasText: title }).first().click({ button: "right" })
    await page.getByRole("menuitem", { name: "Edit details" }).click()
    await dialog.getByRole("button", { name: "See the sound of this file" }).click()
    await dialog.locator(".sound canvas").waitFor()
    check("sound: the answer is in sight", await dialog.locator(".sound-says").evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight))
    await sleep(500)
    await shot(page, `sound-${title.split(" ").at(-1)}`)
    const says = await dialog.locator(".sound-says").innerText()
    const drawn = await dialog.locator(".sound canvas").evaluate((c) => {
      const bright = (row) => c.getContext("2d").getImageData(0, row, c.width, 1).data.reduce((sum, v, i) => sum + (i % 4 === 3 ? 0 : v), 0) / c.width
      return { width: c.width, low: bright(200), high: bright(40) }
    })
    return { says, drawn, edge: await dialog.locator(".sound-edge").evaluateAll((els) => els.map((el) => el.dataset.pitch)) }
  }
  const whole = await look("E2e sound real")
  check("sound: a real FLAC is said to look like one", whole.says.startsWith("Looks like real lossless") && !whole.edge.length, JSON.stringify(whole))
  const cut = await look("E2e sound fake")
  check("sound: one that was an MP3 is found", cut.says.startsWith("Probably not real lossless") && cut.says.includes("MP3 of 128 kbps") && /^1[67]/.test(cut.edge.join()), JSON.stringify(cut))
  check("sound: and its picture is dark above that", cut.drawn.width > 100 && cut.drawn.low > whole.drawn.low * 0.8 && cut.drawn.high < whole.drawn.high * 0.5, JSON.stringify([whole.drawn, cut.drawn]))
  await page.keyboard.press("Escape")
}

async function editDetails({ page, lib }) {
  const main = page.locator("[data-scroll-main]")
  const sidebar = page.locator(".night-sidebar")
  const all = async () => (await apiCall("GET", "/songs?limit=1000&sort=title&order=asc")).data
  const picked = (await all()).filter((s) => s.title.startsWith("Tone ")).slice(0, 3)
  const now = async () => {
    const songs = await all()
    return picked.map((p) => songs.find((s) => s.id === p.id))
  }
  const words = (songs) => songs.map((s) => [s.title, s.artist, s.album, s.genre].join("|"))
  const before = words(await now())
  const row = (title) => main.locator("tbody tr").filter({ hasText: title }).first()
  const open = async () => {
    await page.reload()
    await sidebar.getByRole("button", { name: "All Songs", exact: true }).click()
    await page.getByPlaceholder(/^Search titles/).fill("Tone ")
    await row(picked[2].title).waitFor()
  }
  const dialog = page.getByRole("dialog")
  const field = (name) => dialog.getByRole("textbox", { name, exact: true })
  const edit = async (title) => {
    await row(title).click({ button: "right" })
    await page.getByRole("menuitem", { name: "Edit details" }).click()
    await dialog.waitFor()
  }
  const undo = () => page.getByRole("button", { name: "Undo" }).click()

  await setCrossfade(page, 0)
  await open()
  const playing = lib.get("len_300s.flac")
  await playQueue(page, [playing, ...picked])
  await sleep(800)
  await edit(picked[0].title)
  check("edit-details: it says that files stay", (await dialog.innerText()).includes("Changed in Aurora only. Your files stay as they are."))
  await field("Album").fill("E2E Album One")
  await field("Genre").fill("E2E Genre")
  await field("Title").fill("Tone renamed")
  await page.keyboard.press("Enter")
  await dialog.waitFor({ state: "detached" })
  await row("Tone renamed").waitFor()
  check("edit-details: the list shows the new words", true)
  const queued = () => page.evaluate((id) => window.__auroraTest.player.getState().queue.find((s) => s.id === id)?.title, picked[0].id)
  check("edit-details: the queue shows them", (await queued()) === "Tone renamed", await queued())
  check("edit-details: the playing song goes on", (await readState(page)).isPlaying && (await readState(page)).songId === playing.id)

  // the lyrics on screen are asked for again when their song is renamed
  let asked = 0
  const count = (req) => void (req.url().includes(`/api/songs/${playing.id}/lyrics`) && asked++)
  page.on("request", count)
  await page.getByRole("button", { name: "Open lyrics" }).click()
  await sleep(1200)
  const askedFor = async (work) => {
    const was = asked
    await work()
    await dialog.waitFor({ state: "detached" })
    await sleep(1200)
    return asked - was
  }
  await edit(playing.title)
  const renamed = await askedFor(async () => {
    await field("Title").fill("Tone heard again")
    await page.keyboard.press("Enter")
  })
  check("edit-details: the lyrics of a renamed song are asked for again", renamed > 0, `${renamed} requests`)
  await edit("Tone heard again")
  const back = await askedFor(() => dialog.getByRole("button", { name: "Use the file's details" }).click())
  check("edit-details: and again when the file's words come back", back > 0, `${back} requests`)
  page.off("request", count)

  await sidebar.getByRole("button", { name: "Albums", exact: true }).click()
  await main.locator('.mix-hit[aria-label^="Open E2E Album One by"]').waitFor({ timeout: 10_000 })
  check("edit-details: the album wall has the new album", true)

  // several: what differs stays unless something is typed
  await open()
  for (const title of ["Tone renamed", picked[1].title, picked[2].title]) {
    await main.locator("tbody tr").filter({ hasText: title }).first().getByText(title, { exact: true }).first().click({ modifiers: ["Control"] })
  }
  await edit(picked[1].title)
  check("edit-details: three songs have no title to type", (await field("Title").count()) === 0)
  check("edit-details: a field that differs says so", (await field("Album").getAttribute("placeholder")) === "Different in these songs")
  const albums = (await now()).map((s) => s.album)
  await field("Artist").fill("E2E Artist")
  await page.keyboard.press("Enter")
  await dialog.waitFor({ state: "detached" })
  const three = await now()
  check("edit-details: all three take what was typed", three.every((s) => s.artist === "E2E Artist"), words(three).join(" / "))
  check("edit-details: and keep what differs", three.map((s) => s.album).join() === albums.join())
  await page.getByText("Details of 3 songs saved").waitFor()
  await undo()
  await sleep(800)
  check("edit-details: Undo brings the artists back", (await now()).every((s, i) => s.artist === picked[i].artist), words(await now()).join(" / "))

  // back to the file's words
  await open()
  await edit("Tone renamed")
  await dialog.getByRole("button", { name: "Use the file's details" }).click()
  await dialog.waitFor({ state: "detached" })
  await sleep(800)
  check("edit-details: the file's details are back", words(await now()).join() === before.join(), words(await now()).join(" / "))
  await page.evaluate(() => window.__auroraTest.player.getState().stop())
}

/** The song menu acts on what was right-clicked: the selection only when the click was on it. */
async function menuTargets({ page }) {
  const songs = (await apiCall("GET", "/songs?limit=1000&sort=title&order=asc")).data.filter((s) => s.title.startsWith("Tone ")).slice(0, 3)
  const [a, b, c] = songs.map((s) => s.id)
  const main = page.locator("[data-scroll-main]")
  const row = (i) => main.locator("tbody tr").filter({ hasText: songs[i].title }).first()
  const open = async () => {
    await page.reload()
    await page.locator(".night-sidebar").getByRole("button", { name: "All Songs", exact: true }).click()
    // the songs other scenarios add would push these out of the rows that are drawn
    await page.getByPlaceholder(/^Search titles/).fill("Tone ")
    await main.locator("tbody tr").first().filter({ hasText: "Tone " }).waitFor()
    await row(2).waitFor()
  }
  const select = async () => {
    for (const i of [0, 1]) await row(i).getByText(songs[i].title, { exact: true }).first().click({ modifiers: ["Control"] })
  }
  const added = async (name, at) => {
    const { data: list } = await apiCall("POST", "/playlists", { name })
    await open()
    if (at.selected) await select()
    await row(at.click).click({ button: "right" })
    await page.getByRole("menuitem", { name: "Add to playlist" }).click()
    await page.getByRole("menu", { name: "Add to playlist" }).getByRole("menuitem", { name }).click()
    await sleep(800)
    const ids = (await apiCall("GET", `/playlists/${list.id}`)).data.songs.map((s) => s.id).sort((x, y) => x - y)
    return { ids: ids.join(), still: await main.getByRole("checkbox", { checked: true }).count() }
  }
  const run = Date.now()
  const lone = await added(`e2e menu lone ${run}`, { click: 2 })
  check("song menu: Add to Playlist takes the right-clicked song", lone.ids === `${c}`, `[${lone.ids}]`)
  const inside = await added(`e2e menu inside ${run}`, { selected: true, click: 1 })
  check("song menu: on the selection it takes the selection", inside.ids === [a, b].sort((x, y) => x - y).join(), `[${inside.ids}]`)
  const outside = await added(`e2e menu outside ${run}`, { selected: true, click: 2 })
  check("song menu: outside the selection it takes that song only", outside.ids === `${c}`, `[${outside.ids}]`)
  check("song menu: and the selection stays", outside.still === 2, `${outside.still} still selected`)

  const tag = `e2emenu${run}`
  const tagged = async () => (await apiCall("GET", "/songs?limit=1000")).data
    .filter((s) => s.tags.includes(tag)).map((s) => s.id).sort((x, y) => x - y).join()
  await open()
  await select()
  await row(2).click({ button: "right" })
  await page.getByRole("menuitem", { name: "Tags" }).click()
  await page.getByPlaceholder("Find or add a tag").fill(tag)
  await page.keyboard.press("Enter")
  await sleep(800)
  check("song menu: a tag given outside the selection is on that song only", (await tagged()) === `${c}`, `[${await tagged()}]`)
  const entry = page.getByRole("menuitemcheckbox", { name: tag })
  check("song menu: and is shown as checked", (await entry.getAttribute("aria-checked")) === "true")
  await entry.click()
  await sleep(800)
  check("song menu: pressing it again takes it off", (await tagged()) === "", `[${await tagged()}]`)
  await page.keyboard.press("Escape")
}

/** Small helps: the side bar's order, a new smart playlist begun there, and "Show in list". */
async function smallHelps({ page, lib }) {
  const side = page.locator(".night-sidebar")
  const go = (name) => side.getByRole("button", { name, exact: true }).click()
  const main = page.locator("[data-scroll-main]")
  const run = Date.now()
  const made = { songs: [], playlists: [] }
  try {
    const pages = (await side.locator("nav button").allInnerTexts()).join()
    check("small helps: the pages stand in their order", pages === "All Songs,Recently Added,History,Folders,Mix,Albums", pages)

    check("small helps: the heading says what smart playlists are",
      (await side.getByTitle("Fill themselves by a rule, such as added this month").count()) === 1)
    await go("All Songs")
    await side.getByRole("button", { name: "New smart playlist" }).click()
    const line = page.getByText("Choose what belongs in it, then press Save mix")
    await line.waitFor()
    await main.locator(".view-search input").fill("Tone")
    await page.getByRole("button", { name: "Save mix", exact: true }).click()
    const dialog = page.getByRole("dialog")
    await dialog.getByLabel("Name").fill(`e2e helps ${run}`)
    await dialog.getByRole("button", { name: "Save", exact: true }).click()
    await main.getByText("Updates by itself").waitFor()
    check("small helps: saved, its page says it updates by itself", true)

    const [first, second] = [lib.get("len_45s.flac"), lib.get("len_300s.flac")]
    const { data: list } = await apiCall("POST", "/playlists", { name: `e2e show ${run}` })
    made.playlists.push(list.id)
    for (const s of [first, second]) await apiCall("POST", `/playlists/${list.id}/songs`, { song_id: s.id })
    // enough songs before the playing one that All Songs has not read its row
    for (let i = 0; i < 150; i++) {
      made.songs.push((await apiCall("POST", "/songs", { title: `AAA helps ${String(i).padStart(3, "0")}`, artist: "E2e" })).data.id)
    }
    await page.reload()
    await setCrossfade(page, 0)

    /** The marked row, and how far its middle is from the middle of the view. */
    const shown = async (title) => {
      const row = main.locator("tr[data-shown]")
      await row.waitFor()
      const [text, box, view] = [await row.innerText(), await row.boundingBox(), await main.boundingBox()]
      return { ok: text.includes(title), off: Math.abs(box.y + box.height / 2 - (view.y + view.height / 2)), top: box.y - view.y }
    }
    const show = async () => {
      await page.locator(".night-who").click({ button: "right" })
      await page.getByRole("menuitem", { name: "Show in list" }).click()
    }

    await side.getByRole("button", { name: `e2e show ${run}` }).first().click()
    await main.locator("tbody tr").filter({ hasText: second.title }).first().getByText(second.title, { exact: true }).click()
    await go("Albums")
    await show()
    const inList = await shown(second.title)
    check("small helps: Show in list goes back to the playlist and marks the row", inList.ok)
    await sleep(1600)
    check("small helps: and the mark goes", (await main.locator("tr[data-shown]").count()) === 0)

    await playQueue(page, [second])
    await go("Settings")
    await show()
    const inAll = await shown(second.title)
    check("small helps: from the library it goes to All Songs, the row read and in view",
      inAll.ok && inAll.top > 0 && (await main.locator("h1").first().innerText()).includes("All Songs"), JSON.stringify(inAll))
  } finally {
    await page.evaluate(() => window.__auroraTest.player.getState().stop())
    for (const sp of (await apiCall("GET", "/smart-playlists")).data.filter((p) => p.name === `e2e helps ${run}`)) {
      await apiCall("DELETE", `/smart-playlists/${sp.id}`)
    }
    for (const id of made.playlists) await apiCall("DELETE", `/playlists/${id}`)
    for (const id of made.songs) await apiCall("DELETE", `/songs/${id}`)
  }
}

/** The app's own menu: on rows, on a cover in Mix and in the queue, by mouse and by keyboard. */
async function rightClick({ page, lib }) {
  const main = page.locator("[data-scroll-main]")
  const sidebar = page.locator(".night-sidebar")
  const menu = page.getByRole("menu", { name: "Actions" }).or(page.getByRole("menu", { name: /^\d+ songs$/ }))
  const songs = (await apiCall("GET", "/songs?limit=1000&sort=title&order=asc")).data.filter((s) => s.title.startsWith("Tone ")).slice(0, 2)
  const row = (i) => main.locator("tbody tr").filter({ hasText: songs[i].title }).first()
  const labels = () => menu.getByRole("menuitem").allInnerTexts().then((l) => l.map((t) => t.trim()).join(", "))

  await page.reload()
  await sidebar.getByRole("button", { name: "All Songs", exact: true }).click()
  await page.getByPlaceholder(/^Search titles/).fill("Tone ")
  await row(1).waitFor()
  await sleep(600)

  await row(0).click({ button: "right" })
  await menu.waitFor()
  check("right-click: a row offers its menu", (await labels()).startsWith("Play, Play next, Add to queue, Add to playlist, Tags"), await labels())
  const inside = await menu.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
  })
  check("right-click: the menu is inside the window", inside)
  await page.keyboard.press("Escape")
  check("right-click: Escape closes it", (await menu.count()) === 0)

  // two tags, one after the other, on two songs
  for (const i of [0, 1]) await row(i).getByText(songs[i].title, { exact: true }).first().click({ modifiers: ["Control"] })
  await row(1).click({ button: "right" })
  check("right-click: on a selection it says how many", (await page.getByRole("menu", { name: "2 songs" }).count()) === 1)
  await page.getByRole("menuitem", { name: "Tags" }).click()
  const field = page.getByPlaceholder("Find or add a tag")
  const tags = [`e2eone${Date.now()}`, `e2etwo${Date.now()}`]
  // typed without waiting for the first to be saved
  for (const tag of tags) {
    await field.fill(tag)
    await page.keyboard.press("Enter")
  }
  for (const tag of tags) await page.getByRole("menuitemcheckbox", { name: tag, checked: true }).waitFor()
  const tagged = (await apiCall("GET", "/songs?limit=1000")).data
    .filter((s) => tags.every((t) => s.tags.includes(t))).map((s) => s.id).sort((x, y) => x - y)
  check("right-click: two tags added to two selected songs",
    tagged.join() === songs.map((s) => s.id).sort((x, y) => x - y).join(), `[${tagged}]`)
  check("right-click: the menu stays open for several", (await field.count()) === 1)
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")
  check("right-click: Escape closes the list, then the menu", (await page.getByRole("menu").count()) === 0)
  await page.keyboard.press("Escape")

  // the pointer: what it is on is lit at once, also while it keeps moving past an open list
  await row(0).click({ button: "right" })
  await menu.waitFor()
  await sleep(200)
  const entry = async (name) => {
    const box = await menu.getByRole("menuitem", { name, exact: true }).boundingBox()
    return { x: box.x + 60, y: box.y + box.height / 2 }
  }
  const lit = (list = menu) => list.locator(".menu-item").evaluateAll((all) => {
    const grounds = all.map((el) => getComputedStyle(el).backgroundColor.match(/[\d.]+/g).map(Number).at(-1))
    const most = Math.max(...grounds)
    // the three on top have a ground of their own
    return all.filter((el, i) => (el.closest(".app-menu-tiles") ? el.matches(":hover") : grounds[i] === most && most > 0)).map((el) => el.querySelector(".app-menu-word, .app-menu-name").textContent)
  })
  const [play, addTo, tagsAt, edit] = [await entry("Play"), await entry("Add to playlist"), await entry("Tags"), await entry("Edit details")]
  await page.mouse.move(play.x - 30, play.y)
  await page.mouse.move(edit.x, edit.y, { steps: 6 })
  check("right-click: passing over an entry does not open its list", (await field.count()) === 0 && (await page.getByPlaceholder("Search playlists").count()) === 0)
  check("right-click: the entry under the pointer is lit", (await lit()).join() === "Edit details", (await lit()).join())
  await page.mouse.move(tagsAt.x, tagsAt.y, { steps: 3 })
  await field.waitFor()
  const late = []
  for (let y = tagsAt.y; y <= edit.y; y += 3) {
    await page.mouse.move(tagsAt.x, y)
    const now = (await lit()).join()
    const on = await menu.locator(".menu-item:hover .app-menu-word").allInnerTexts()
    if (on.length && now !== on.join()) late.push(`${on} ${now}`)
  }
  check("right-click: with a list open the light follows a pointer that never rests", !late.length && (await field.count()) === 0, late.slice(0, 4).join(" | "))
  await page.mouse.move(tagsAt.x, tagsAt.y)
  await field.waitFor()
  const beside = page.getByRole("menu", { name: "Tags" })
  const into = await beside.getByRole("menuitemcheckbox").nth(1).boundingBox()
  await page.mouse.move(into.x + 30, into.y + 10, { steps: 8 })
  check("right-click: on the way into the list it stays open", (await field.count()) === 1)
  check("right-click: and in there the one under the pointer is lit", (await lit(beside)).join() === (await beside.locator(".menu-item:hover .app-menu-name").allInnerTexts()).join() && (await lit(beside)).length === 1, (await lit(beside)).join())
  await page.mouse.move(addTo.x, addTo.y, { steps: 2 })
  await page.getByPlaceholder("Search playlists").waitFor()
  check("right-click: from one list to the other", (await field.count()) === 0)
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")

  // the keyboard: Shift+F10 on the focused row, arrows, and back to where the focus was
  const dots = row(0).getByRole("button", { name: /^More for/ })
  await dots.focus()
  await page.keyboard.press("Shift+F10")
  await menu.waitFor()
  const chosen = () => page.evaluate(() => document.activeElement.textContent.trim())
  check("right-click: Shift+F10 opens it with the first entry chosen", (await chosen()) === "Play", await chosen())
  await page.keyboard.press("ArrowRight")
  check("right-click: arrows move among what stands side by side", (await chosen()) === "Play next", await chosen())
  await page.keyboard.press("ArrowDown")
  check("right-click: and down to the entries below", (await chosen()) === "Add to playlist", await chosen())
  await page.keyboard.press("Escape")
  check("right-click: the focus goes back", await dots.evaluate((el) => el === document.activeElement))

  // a cover of the wall
  await sidebar.getByRole("button", { name: "Mix", exact: true }).click()
  const cover = main.locator(".mix-hit").first()
  await cover.waitFor()
  await sleep(800)
  await cover.click({ button: "right" })
  await menu.waitFor()
  check("right-click: a cover in Mix offers its menu", (await labels()).startsWith("Play, Play next, Add to queue"), await labels())
  await menu.getByRole("menuitem", { name: "Play", exact: true }).click()
  await sleep(1200)
  check("right-click: Play on a cover plays it", (await readState(page)).isPlaying)

  // an album on its wall, and its page through the menu
  await sidebar.getByRole("button", { name: "Albums", exact: true }).click()
  const album = main.locator(".mix-hit").first()
  await album.waitFor()
  await sleep(800)
  const name = await album.evaluate((el) => el.getAttribute("aria-label").match(/^Open (.*) by /)[1])
  await album.click({ button: "right" })
  await menu.waitFor()
  check("right-click: an album offers its menu", (await labels()).startsWith("Play, Play next, Add to queue"), await labels())
  await menu.getByRole("menuitem", { name: "Go to album" }).click()
  await main.getByRole("heading", { level: 1, name, exact: true }).waitFor()
  check("right-click: Go to album opens it", true, name)

  // a song taken out of the queue
  await setCrossfade(page, 0)
  await playQueue(page, [lib.get("len_300s.flac"), lib.get("len_20s.flac"), lib.get("tone_16_44.flac")])
  await page.getByRole("button", { name: "Open queue" }).click()
  const panel = page.locator("[data-side-panel]")
  await panel.waitFor()
  await sleep(500)
  const out = lib.get("len_20s.flac")
  await panel.getByText(out.title, { exact: true }).click({ button: "right" })
  await menu.getByRole("menuitem", { name: "Remove from the queue" }).click()
  const queue = await page.evaluate(() => window.__auroraTest.player.getState().queue.map((s) => s.id))
  check("right-click: a queue item is removed", queue.length === 2 && !queue.includes(out.id), `[${queue}]`)
  await page.getByRole("button", { name: "Close queue panel" }).click()

  // playing a playlist where it was clicked, in the side bar
  const walk = `e2e walk ${Date.now()}`
  const made = (await apiCall("POST", "/playlists", { name: walk })).data
  try {
    for (const file of ["len_45s.flac", "len_20s.flac"]) await apiCall("POST", `/playlists/${made.id}/songs`, { song_id: lib.get(file).id })
    await page.reload()
    const entry = sidebar.locator(".has-more").filter({ hasText: walk })
    const button = sidebar.getByRole("button", { name: new RegExp(`^(Play|Pause) ${walk}$`) })
    await entry.waitFor()
    await page.mouse.move(700, 400)
    const seen = () => button.evaluate((el) => getComputedStyle(el).opacity)
    check("side bar: no Play button until the row is pointed at", (await seen()) === "0", await seen())
    await entry.hover()
    await sleep(300)
    const box = await button.boundingBox()
    check("side bar: the picture becomes a Play button, 32 px at least", (await seen()) === "1" && box.width >= 32 && box.height >= 32, `${box.width}×${box.height}`)
    const loaded = () => page.evaluate(() => {
      const p = window.__auroraTest.player.getState()
      return { list: p.queuePlaylistId, song: p.currentSong?.id, playing: p.isPlaying }
    })
    await button.click()
    await sleep(900)
    check("side bar: Play plays the playlist from its first song", (await loaded()).list === made.id && (await loaded()).song === lib.get("len_45s.flac").id && (await loaded()).playing)
    await sidebar.getByRole("button", { name: `Pause ${walk}`, exact: true }).click()
    check("side bar: the same button pauses it", !(await loaded()).playing)
    await playQueue(page, [lib.get("tone_16_44.flac")])
    const row = entry.getByRole("button").first()
    await row.dblclick()
    await sleep(900)
    check("side bar: a double click on the row plays it, and opens its page", (await loaded()).list === made.id && (await main.locator("h1").textContent()) === walk)
  } finally {
    await apiCall("DELETE", `/playlists/${made.id}`)
  }
}

/** A press on a row switches it and Reset brings it back, search finds the lyrics, and the song page's words stay there. */
async function settings({ page, lib }) {
  await page.reload()
  await page.locator(".night-sidebar").getByRole("button", { name: "Settings", exact: true }).click()
  await page.getByRole("navigation", { name: "Groups of settings" }).getByRole("button", { name: "Playback" }).click()
  const row = page.locator('[data-setting="continue"]')
  const keep = row.getByRole("switch")
  const state = () => keep.getAttribute("aria-checked")
  if ((await state()) !== "true") await keep.click()
  await row.locator(".set-line").click()
  check("settings: a press on the row switches it", (await state()) === "false")
  const stood = await keep.boundingBox()
  await row.getByRole("button", { name: "Reset Keep playing" }).click()
  check("settings: Reset brings it back", (await state()) === "true")
  check("settings: and the switch never moved", JSON.stringify(await keep.boundingBox()) === JSON.stringify(stood))

  await page.getByRole("searchbox").fill("lyrics")
  check("settings: search finds “lyrics”", (await page.locator('[data-setting="lyrics-online"]').count()) === 1)
  await page.getByRole("searchbox").fill("")

  await playQueue(page, [lib.get("len_300s.flac")])
  const words = page.locator(".sky-lyrics")
  await pressBar(page, "Open")
  await sleep(900)
  await page.getByRole("button", { name: "Open lyrics" }).click()
  await sleep(600)
  check("settings: lyrics open on the song page", !(await words.evaluate((el) => el.inert)))
  await pressBar(page, "Close")
  await sleep(900)
  check("settings: and are closed after leaving it",
    (await page.locator("[data-side-panel]").count()) === 0 && (await page.getByRole("button", { name: "Open lyrics" }).getAttribute("aria-expanded")) === "false")
}

/** The song page: the player says what plays, the next cover says that it is next, the light show is switched there, and
    covers are carried to another place in the queue. Without 3D graphics the covers are plain pictures. */
async function songPage({ page, lib }) {
  const before = page.viewportSize()
  const long = "A title so long that it takes both of its lines, from one side of the window right to the other one"
  const songs = ["len_300s.flac", "len_45s.flac", "len_20s.flac", "tone.mp3", "tone.wav"].map((f) => lib.get(f))
  songs[0] = { ...songs[0], title: long }
  const player = () => page.evaluate(() => {
    const { queue, currentSong, isPlaying } = window.__auroraTest.player.getState()
    return { queue: queue.map((s) => s.id).join(), song: currentSong.id, isPlaying }
  })
  const order = (...at) => at.map((i) => songs[i].id).join()
  const cover = (at) => page.locator(`[data-cover-at="${at}"]`)
  const middle = async (at) => {
    const box = await cover(at).boundingBox()
    return [box.x + box.width / 2, box.y + box.height / 2]
  }
  const near = ([x, y], [a, b]) => Math.hypot(x - a, y - b) <= 2
  /** take the cover at x, y with the pointer; it is in the hand from the second move on */
  const take = async (x, y) => {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y - 10)
  }
  const words = page.locator(".night-tx")
  const next = page.locator('.night-queued[data-away="1"] .night-caption')
  try {
    await page.setViewportSize({ width: 1280, height: 800 })
    await setCrossfade(page, 0)
    await setRepeat(page, "none")
    await playQueue(page, songs)
    for (const [width, height] of [[1280, 800], [800, 700], [600, 800]]) {
      await page.setViewportSize({ width, height })
      await sleep(400)
      const hit = await page.evaluate(() => {
        const bar = document.querySelector(".night-bar")
        const box = (selector) => bar.querySelector(selector).getBoundingClientRect()
        const opens = (x, y) => document.elementFromPoint(x, y)?.className === "night-open"
        const [wave, keys, text] = [box(".night-seek-bar"), box(".night-tp"), box(".night-tx b")]
        const covered = [...bar.querySelectorAll("button:not(.night-open):not(:disabled)")].filter((button) => {
          const b = button.getBoundingClientRect()
          return b.width && document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest("button") !== button
        })
        return {
          open: opens(text.x + 5, text.y + text.height / 2) && opens(keys.right + 6, keys.y + keys.height / 2),
          wave: [-8, wave.height / 2].some((y) => opens(wave.x + wave.width / 2, wave.y + y)),
          between: [...bar.querySelectorAll(".night-tp, .night-side")].some((group) => {
            const all = [...group.children].map((one) => one.getBoundingClientRect()).filter((b) => b.width)
            return all.slice(1).some((b, i) => opens((all[i].right + b.left) / 2, b.y + b.height / 2))
          }),
          covered: covered.map((button) => button.getAttribute("aria-label")),
        }
      })
      check(`song page: at ${width}, the empty places of the bar open it, not the wave, what is near it or the gap between two buttons`, hit.open && !hit.wave && !hit.between, JSON.stringify(hit))
      check(`song page: at ${width}, every button of the bar can be pressed`, hit.covered.length === 0, hit.covered.join())
    }
    await page.setViewportSize({ width: 1280, height: 800 })
    await sleep(400)
    const stood = await words.boundingBox()
    await pressBar(page, "Open")
    await sleep(1200)
    check("song page: the player still says what plays", (await words.locator("b").textContent()) === long && (await words.isVisible()))
    const moved = await words.boundingBox()
    check("song page: its words take the cover's place", Math.abs(stood.x - 45 - moved.x) < 1 && moved.y === stood.y, `${stood.x} → ${moved.x}`)
    check("song page: the next cover says that it is next", (await next.innerText()).replace(/\s+/g, " ") === `Up next ${songs[1].title}`, await next.innerText())
    for (const [width, height] of [[1100, 700], [1280, 800], [1920, 1080]]) {
      await page.setViewportSize({ width, height })
      await sleep(400)
      const [under, title] = await page.evaluate(async () => {
        // a slow computer takes its time: measured once the cover stands still
        const caption = document.querySelector('.night-queued[data-away="1"] .night-caption')
        const until = performance.now() + 10_000
        for (let before = NaN, still = 0; still < 10 && performance.now() < until; ) {
          await new Promise(requestAnimationFrame)
          const { bottom } = caption.getBoundingClientRect()
          still = Math.abs(bottom - before) < 0.05 ? still + 1 : 0
          before = bottom
        }
        const box = (el) => {
          const range = document.createRange()
          range.selectNodeContents(el)
          return range.getBoundingClientRect().toJSON()
        }
        return [caption.getBoundingClientRect().toJSON(), box(document.querySelector(".night-title h2"))]
      })
      check(`song page at ${width}x${height}: “Up next” ends above the title`, under.bottom <= title.top && under.right <= width, `${under.bottom.toFixed(1)}, title from ${title.top.toFixed(1)}`)
    }
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.getByRole("button", { name: "Open lyrics" }).click()
    await sleep(1200)
    check("song page: beside the lyrics nothing stands", !(await next.isVisible()))
    await page.getByRole("button", { name: "Open lyrics" }).click()
    await sleep(1200)

    const light = page.locator(".night-light")
    const show = () => page.evaluate(() => window.__auroraTest.settings.getState().lightShow)
    await page.getByRole("button", { name: "Open queue" }).click()
    await sleep(700)
    const panel = await page.locator("[data-side-panel]").boundingBox()
    const beside = await light.boundingBox()
    check("song page: the light switch stands beside the open queue", beside.x + beside.width <= panel.x && beside.x > 130, `${beside.x + beside.width}, queue from ${panel.x}`)
    const spot = await middle(1)
    check("song page: the open queue lies over the covers", await page.evaluate(([x, y]) => document.elementFromPoint(x, y).closest("[data-side-panel]") !== null, spot))
    await page.keyboard.press("Escape")
    await sleep(600)
    await light.locator("label").filter({ hasText: "Calm" }).click()
    check("song page: the light show is switched", (await show()) === "calm" && (await light.getByRole("radio", { name: "Calm" }).isChecked()))
    const { isPlaying } = await player()
    const focused = await page.evaluate(() => document.activeElement.outerHTML.slice(0, 60))
    await page.keyboard.press("Space")
    const { isPlaying: then } = await player()
    check("song page: and Space still plays and pauses after it", then === !isPlaying, `${isPlaying} → ${then}, the focus on ${focused}`)
    await page.keyboard.press("Space")
    await light.getByRole("radio", { name: "Calm" }).focus()
    await page.keyboard.press("ArrowRight")
    check("song page: the arrow keys switch it too", (await show()) === "off")
    await page.evaluate(() => window.__auroraTest.settings.getState().setLightShow("full"))
    await page.evaluate(() => document.activeElement.blur())

    const [first, second] = [await middle(1), await middle(2)]
    await take(first[0] + 20, first[1] + 10)
    await page.mouse.move(second[0] + 20, second[1] - 60, { steps: 10 })
    await sleep(900)
    check("carry: the cover is in the hand where it was taken", near(await middle(1), [second[0], second[1] - 60]), `${await middle(1)}, pointer over ${second}`)
    check("carry: the one behind it makes way, and is next now", near(await middle(2), first) && (await next.innerText()).includes(songs[2].title), `${await middle(2)} of ${first}`)
    check("carry: the queue waits until it is let go", (await player()).queue === order(0, 1, 2, 3, 4))
    await page.mouse.up()
    await sleep(900)
    const after = await player()
    check("carry: let go, its song has that place and nothing else plays", after.queue === order(0, 2, 1, 3, 4) && after.song === songs[0].id, after.queue)
    check("carry: and its cover stands there", near(await middle(2), second), `${await middle(2)} of ${second}`)

    await take(...(await middle(1)))
    await page.mouse.move(400, 300, { steps: 10 })
    await page.keyboard.press("Escape")
    await page.mouse.up()
    await sleep(900)
    const back = await player()
    check("carry: Escape puts it back, and the song page stays", back.queue === after.queue && back.song === after.song && near(await middle(1), first)
      && (await page.locator("html[data-night-now]").count()) === 1, back.queue)

    await cover(2).focus()
    await page.keyboard.press("Alt+ArrowRight")
    await sleep(900)
    check("carry: Alt and an arrow move it by one, and keep it in focus", (await player()).queue === order(0, 2, 3, 1, 4)
      && (await page.evaluate(() => document.activeElement.dataset.coverAt)) === "3", (await player()).queue)

    // the next song starts while a cover is in the hand
    const held = await middle(2)
    await take(...held)
    await page.mouse.move(held[0] - 12, held[1] - 30, { steps: 4 })
    await page.evaluate(() => window.__auroraTest.player.getState().next())
    await sleep(1200)
    check("carry: it stays in the hand when the next song starts", near(await middle(2), [held[0] - 12, held[1] - 20]), `${await middle(2)}, taken at ${held}`)
    await page.mouse.up()
    await sleep(900)
    const on = await player()
    check("carry: and goes to the place it is held over then", on.queue === order(0, 2, 1, 3, 4) && on.song === songs[2].id, on.queue)

    await cover(2).click()
    await sleep(600)
    const pressed = await player()
    check("carry: a press without moving still plays it", pressed.song === songs[1].id && pressed.queue === on.queue)
    await pressBar(page, "Close")
  } finally {
    await page.evaluate(() => window.__auroraTest.settings.getState().setLightShow("full"))
    await page.setViewportSize(before)
  }
}

/** Words without times offer the lookup; with times the sung line is marked and moves on with the song.
    LRCLIB is a stand-in here: the server must have been started with the same AURORA_LRCLIB_URL. */
async function wordsInTime({ page, lib }) {
  const standIn = process.env.AURORA_LRCLIB_URL
  if (!standIn?.startsWith("http://127.0.0.1:")) return check("words: a stand-in for LRCLIB is set", false, "AURORA_LRCLIB_URL")
  const song = lib.get("len_45s.flac")
  const beside = join(AUDIO_DIR, "len_45s.lrc")
  const besideNext = join(AUDIO_DIR, "len_20s.lrc")
  const late = join(AUDIO_DIR, "len_300s.lrc")
  let slow = 0
  const lines = ["paper boats go by", "the kettle hums along", "a window left ajar", "and nobody is late"]
  const asked = []
  const server = createServer((req, res) => {
    asked.push(new URL(req.url, standIn).pathname)
    res.setHeader("content-type", "application/json")
    setTimeout(() => res.end(JSON.stringify({ syncedLyrics: lines.map((l, i) => `[00:${String(i * 5).padStart(2, "0")}.00]${l}`).join("\n") })), slow)
  })
  await new Promise((done) => server.listen(Number(new URL(standIn).port), "127.0.0.1", done))
  for (const path of [beside, besideNext]) writeFileSync(path, lines.join("\n"), { flag: "wx" })
  const lookup = (on) => page.evaluate((on) => window.__auroraTest.settings.getState().setLyricsOnlineLookup(on), on)
  const sung = (root) => page.evaluate((root) => document.querySelector(`${root} button[aria-current="true"]`)?.textContent ?? null, root)
  try {
    await setCrossfade(page, 0)
    await lookup(false)
    await playQueue(page, [song])
    await pressBar(page, "Open")
    await sleep(900)
    await page.getByRole("button", { name: "Open lyrics" }).click()
    const words = page.locator(".sky-lyrics")
    await words.getByRole("button", { name: "Find timed lyrics online" }).waitFor()
    check("words without times: none is marked", (await words.locator("[aria-current]").count()) === 0)
    check("words without times: nothing is sent with the lookup off", asked.length === 0, asked.join(" "))
    await words.getByRole("button", { name: "Find timed lyrics online" }).click()
    await words.locator(".sky-lines button").first().waitFor()
    const first = await sung(".sky-lyrics")
    check("timed words: the sung line is marked", lines.includes(first), String(first))
    await sleep(5500)
    const then = await sung(".sky-lyrics")
    check("timed words: the mark moves on with the song", lines.indexOf(then) > lines.indexOf(first), `${first} → ${then}, at ${await page.evaluate(() => window.Howler._howls.map((h) => `${h.playing()} ${h.seek()}`).join())}`)

    await words.getByRole("button", { name: lines[3] }).click()
    await sleep(900)
    check("timed words: a press on a line goes there", (await sung(".sky-lyrics")) === lines[3] && (await readState(page)).seek >= 15)

    const list = page.locator(".sky-lines")
    const top = () => list.evaluate((el) => Math.round(el.scrollTop))
    const stood = await top()
    await list.hover()
    await page.mouse.wheel(0, -200)
    await sleep(700)
    const moved = await top()
    await sleep(1500)
    check("timed words: a scroll by hand is left alone", moved < stood - 100 && (await top()) === moved, `${stood} → ${moved} → ${await top()}`)
    await sleep(2800)
    check("timed words: and the song is followed again after 4 s", Math.abs((await top()) - stood) <= 2, `${await top()} of ${stood}`)

    // the side panel, on any other page
    await pressBar(page, "Close")
    await lookup(false)
    await sleep(900)
    await page.getByRole("button", { name: "Open lyrics" }).click()
    const panel = page.locator("[data-side-panel]")
    await panel.getByRole("button", { name: "Find timed lyrics online" }).click()
    await panel.locator("button[aria-current]").waitFor()
    check("words in the panel: the sung line is marked", lines.includes(await sung("[data-side-panel]")))
    check("words: LRCLIB was asked once", asked.length === 1, asked.join(" "))

    slow = 2500
    await playQueue(page, [lib.get("len_20s.flac")])
    await panel.getByText("Looking for timed lyrics…").waitFor({ timeout: 2000 })
    check("words of the file: there while LRCLIB is still asked", (await panel.getByText(lines[0]).count()) === 1 && (await panel.locator("button[aria-current]").count()) === 0)
    await panel.locator("button[aria-current]").waitFor()

    // words that start late, with a break in them
    writeFileSync(late, "[00:40.00]paper boats go by\n[00:50.00]\n[00:55.00]and nobody is late", { flag: "wx" })
    await playQueue(page, [lib.get("len_300s.flac")])
    const notes = panel.getByRole("button", { name: "Music", exact: true })
    await notes.first().waitFor()
    await sleep(900)
    const gap = await panel.locator("button").filter({ hasText: "Music" }).first().evaluate((el) => Math.round(el.getBoundingClientRect().top - el.parentElement.parentElement.getBoundingClientRect().top))
    check("words in the panel: the wait and the break are note signs", (await notes.count()) === 2 && (await notes.first().getAttribute("aria-current")) === "true", `${await notes.count()}`)
    check("words in the panel: the first line stands near the top", gap >= 0 && gap < 40, `${gap}px`)
    await page.getByRole("button", { name: "Close lyrics panel" }).click()
    await pressBar(page, "Open")
    await sleep(900)
    await page.getByRole("button", { name: "Open lyrics" }).click()
    await words.getByRole("button", { name: "Music", exact: true }).first().waitFor()
    check("words on the song page: the same note signs", (await words.getByRole("button", { name: "Music", exact: true }).count()) === 2)
    await pressBar(page, "Close")

    // a song without any
    await lookup(false)
    await playQueue(page, [lib.get("tone.mp3")])
    await sleep(900)
    await page.getByRole("button", { name: "Open lyrics" }).click()
    await panel.getByRole("button", { name: "Find lyrics online" }).waitFor()
    await sleep(400)
    const middles = await panel.locator(".lyrics-none").evaluate((el) =>
      [...el.querySelectorAll("svg, p, button")].map((e) => {
        const box = e.getBoundingClientRect()
        return Math.round(box.x + box.width / 2)
      }))
    check("no words in the panel: all of it is centered", middles.length === 6 && Math.max(...middles) - Math.min(...middles) <= 1, middles.join())
    await page.getByRole("button", { name: "Close lyrics panel" }).click()
  } finally {
    for (const path of [beside, besideNext, late]) rmSync(path, { force: true })
    await lookup(false)
    server.close()
  }
}

/** Words in another language are held back, and the listener can take them, find others, bring their own or say there are none. */
async function ownLyrics({ page, lib }) {
  const standIn = process.env.AURORA_LRCLIB_URL
  if (!standIn?.startsWith("http://127.0.0.1:")) return check("own lyrics: a stand-in for LRCLIB is set", false, "AURORA_LRCLIB_URL")
  const song = lib.get("len_45s.flac")
  const timed = (lines) => lines.map((l, i) => `[00:${String(i * 5).padStart(2, "0")}.00]${l}`).join("\n")
  const hindi = ["काग़ज़ की नाव चली जाए", "खिड़की आधी खुली रहे"]
  const telugu = ["కాగితం పడవ వెళ్ళిపోతుంది", "కిటికీ సగం తెరిచి ఉంది"]
  const hit = (id, album, duration, lines) => ({ id, trackName: "Paper boat", artistName: "Mira Vale", albumName: album, duration, syncedLyrics: timed(lines) })
  const all = [hit(6, "Harbor (Hindi)", 99, hindi), hit(7, "Harbor", 45, telugu)]
  const asked = []
  const server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, standIn)
    asked.push(pathname)
    res.setHeader("content-type", "application/json")
    if (searchParams.get("q") === "nobody") return res.end("[]")
    res.end(JSON.stringify(pathname === "/api/search" ? all : all.find((h) => pathname.endsWith(`/${h.id}`)) ?? all[0]))
  })
  await new Promise((done) => server.listen(Number(new URL(standIn).port), "127.0.0.1", done))
  const { data: list } = await apiCall("POST", "/playlists", { name: "Telugu evenings", color: "#a78bfa" })
  await apiCall("POST", `/playlists/${list.id}/songs`, { song_id: song.id })
  const lookup = (on) => page.evaluate((on) => window.__auroraTest.settings.getState().setLyricsOnlineLookup(on), on)
  // a scenario before this one may have found words for it
  await apiCall("DELETE", `/songs/${song.id}/lyrics/choice`)
  const words = page.locator(".sky-lyrics")
  const press = (name) => words.getByRole("button", { name, exact: true }).click()
  const dialog = page.getByRole("dialog", { name: /^Lyrics for / })
  const gone = () => dialog.waitFor({ state: "detached" })
  try {
    await setCrossfade(page, 0)
    await lookup(true)
    await playQueue(page, [song])
    await pressBar(page, "Open")
    await sleep(900)
    await page.getByRole("button", { name: "Open lyrics" }).click()
    await words.getByText(/^Found lyrics in Hindi/).waitFor()
    check("own lyrics: words in other letters than the playlist's are held back", (await words.getByText(hindi[0]).count()) === 0)
    await shot(page, "lyrics-held-back")
    await press("Show them anyway")
    await words.getByText(hindi[0]).waitFor()

    await press("Wrong lyrics?")
    const hits = dialog.locator(".lyrics-hit")
    await hits.nth(1).waitFor()
    const first = await hits.first().innerText()
    check("own lyrics: what is as long as the song stands first, with its first lines", first.includes(telugu[0]) && first.includes("Follows the song"), first)
    check("own lyrics: another length is said", (await hits.nth(1).innerText()).includes("0:54 longer"), await hits.nth(1).innerText())
    await shot(page, "lyrics-search")
    await dialog.getByRole("textbox").fill("nobody")
    await page.keyboard.press("Enter")
    await dialog.getByText("Nothing found.").waitFor()
    await dialog.getByRole("textbox").fill("paper boat")
    await page.keyboard.press("Enter")
    await hits.first().click()
    await gone()
    await words.getByText(telugu[0]).waitFor()
    check("own lyrics: those picked are shown, and follow the song", (await words.locator(".sky-lines button").count()) === 2)

    // the second line is said to be sung 5 s in; the listener hears it now
    const sung = () => page.evaluate(() => document.querySelector('.sky-lyrics button[aria-current="true"]')?.textContent ?? null)
    await page.evaluate(() => window.__auroraTest.player.getState().setSeek(0))
    await words.getByRole("button", { name: telugu[0] }).click()
    await press("Too early or late?")
    await page.waitForFunction(() => window.__auroraTest.player.getState().seek > 1.5)
    await words.getByRole("button", { name: telugu[1] }).click()
    await sleep(400)
    check("own lyrics: a line pressed as it is sung is the one that is sung", (await sung()) === telugu[1], String(await sung()))
    await shot(page, "lyrics-timing")
    await words.getByRole("button", { name: "Show the words later" }).click()
    const said = await words.locator(".lyrics-timing span").textContent()
    check("own lyrics: how far they were moved is said", /^[23](\.\d+)? s earlier$/.test(said), said)
    await press("Done")

    await press("Wrong lyrics?")
    await dialog.getByRole("button", { name: "Write or paste them" }).click()
    await dialog.getByRole("textbox").fill("my own paper boat\nand a window")
    await shot(page, "lyrics-own")
    await dialog.getByRole("button", { name: "Save" }).click()
    await gone()
    await words.getByText("my own paper boat").waitFor()
    await page.reload()
    const before = asked.length
    await lookup(true)
    await playQueue(page, [song])
    await sleep(900)
    await page.getByRole("button", { name: "Open lyrics" }).click()
    const panel = page.locator("[data-side-panel]")
    await panel.getByText("my own paper boat").waitFor()
    check("own lyrics: they stay, and nothing is asked for them", asked.length === before, asked.slice(before).join(" "))
    await shot(page, "lyrics-panel")

    await panel.getByRole("button", { name: "Wrong lyrics?" }).click()
    await dialog.getByRole("button", { name: "It has no lyrics" }).click()
    await gone()
    await panel.getByText("You said this song has no lyrics.").waitFor()
    await shot(page, "lyrics-none")
    await panel.getByRole("button", { name: "Look again" }).click()
    await panel.getByText(/^Found lyrics in Hindi/).waitFor()
    check("own lyrics: taken back, Aurora looks itself again", true)
    await page.getByRole("button", { name: "Close lyrics panel" }).click()
  } finally {
    await lookup(false)
    await apiCall("DELETE", `/playlists/${list.id}`)
    await apiCall("DELETE", `/songs/${song.id}/lyrics/choice`)
    server.close()
  }
}

/** How the words sound: offered only where the song needs it, lit with its line, and the choice is kept. */
async function pronunciation({ page, lib }) {
  const beside = join(AUDIO_DIR, "len_300s.lrc")
  const lines = ["これは紙の舟です", "paper boats go by", "Ветер поёт в саду", "今日はいい天気ですね"]
  const sounds = "kore wa kami no fune desu"
  const words = page.locator(".sky-lyrics")
  const show = (root) => root.getByRole("button", { name: "Show pronunciation" })
  // where the middle of the sung line stands in its list
  const middle = (root) => page.locator(`${root} button[aria-current="true"]`).evaluate((el) => {
    const list = el.parentElement.closest(".overflow-y-auto, .sky-lines")
    return Math.round(el.getBoundingClientRect().top + el.offsetHeight / 2 - list.getBoundingClientRect().top)
  })
  writeFileSync(beside, lines.map((l, i) => `[0${i}:00.00]${l}`).join("\n"), { flag: "wx" })
  try {
    await playQueue(page, [lib.get("len_300s.flac")])
    await pressBar(page, "Open")
    await sleep(900)
    await page.getByRole("button", { name: "Open lyrics" }).click()
    await show(words).waitFor()
    check("pronunciation: not shown until asked for", (await page.locator(".latin-line").count()) === 0)
    await words.getByRole("button", { name: lines[2] }).click()
    await sleep(900)
    const stood = await middle(".sky-lyrics")
    const button = await show(words).boundingBox()
    await show(words).click()
    await sleep(900)
    const under = await words.locator(".latin-line").allTextContents()
    check("pronunciation: under each line that needs it", under.length === 3 && under[0] === sounds, under.join(" | "))
    check("pronunciation: a screen reader gets the words alone",
      (await words.getByRole("button", { name: lines[0], exact: true }).count()) === 1
        && (await words.locator(`.sky-lines [lang="ja"]`).first().textContent()) === lines[0])
    check("pronunciation: the sung line still stands at its place", Math.abs((await middle(".sky-lyrics")) - stood) <= 2, `${await middle(".sky-lyrics")} of ${stood}`)
    const hide = await words.getByRole("button", { name: "Hide pronunciation" }).boundingBox()
    check("pronunciation: and the button has not moved", hide.x === button.x && hide.y === button.y, `${button.x},${button.y} → ${hide.x},${hide.y}`)

    await pressBar(page, "Close")
    await sleep(900)
    await page.getByRole("button", { name: "Open lyrics" }).click()
    const panel = page.locator("[data-side-panel]")
    await panel.getByRole("button", { name: "Hide pronunciation" }).waitFor()
    check("pronunciation: the choice holds in the panel", (await panel.locator(".latin-line").count()) === 3)
    check("pronunciation: nothing is cut off in the panel",
      await panel.locator(".latin-line, button").evaluateAll((all) => all.every((el) => el.scrollWidth <= el.clientWidth + 1)))
    await panel.getByRole("button", { name: "Hide pronunciation" }).click()
    check("pronunciation: and can be hidden again", (await panel.locator(".latin-line").count()) === 0)
    await page.getByRole("button", { name: "Close lyrics panel" }).click()

    await playQueue(page, [lib.get("len_20s.flac")])
    await page.getByRole("button", { name: "Open lyrics" }).click()
    await panel.getByText("No lyrics found").or(panel.locator("button[aria-current]").first()).waitFor()
    check("pronunciation: no button where no song needs it", (await show(panel).count()) === 0)
    await page.getByRole("button", { name: "Close lyrics panel" }).click()
  } finally {
    rmSync(beside, { force: true })
    await page.evaluate(() => window.__auroraTest.settings.getState().setShowPronunciation(false))
  }
}

/** Stands in for Mozilla's engine: takes the files as the real one does and answers line by line, taking its time. */
const PRETENDED_ENGINE = `function loadBergamot(module) {
  class List { constructor() { this.items = [] } push_back(item) { this.items.push(item) } delete() {} }
  class AlignedMemory { constructor(size) { this.bytes = new Uint8Array(size) } getByteArrayView() { return this.bytes } }
  const says = (memory) => new TextDecoder().decode(memory.bytes)
  setTimeout(() => module.onRuntimeInitialized())
  return {
    AlignedMemory, AlignedMemoryList: List, VectorString: List, VectorResponseOptions: List,
    TranslationModel: class {
      constructor(from, to, config, model, lex, vocabs) {
        this.is = [new TextDecoder().decode(module.wasmBinary), from, to, says(model), says(lex), ...vocabs.items.map(says)].join(" ")
      }
    },
    BlockingService: class {
      translate(model, texts) {
        const until = Date.now() + 400
        while (Date.now() < until);
        const text = model.is === "engine ja en model lex vocab"
          ? texts.items[0].split("\\n").map((line) => "In English this line has " + line.length + " signs and goes on for a while").join("\\n")
          : "wrong files: " + model.is
        return { get: () => ({ getTranslatedText: () => text }), delete() {} }
      }
    },
  }
}`

/** The words in English: nothing is downloaded before it is asked for, the sung line stays where it is while the English
 *  comes in, and the files can be removed. Engine, files and download are pretended. */
async function translation({ page, lib }) {
  const beside = join(AUDIO_DIR, "len_300s.lrc")
  const english = join(AUDIO_DIR, "len_45s.lrc")
  const untimed = join(AUDIO_DIR, "len_20s.lrc")
  const verse = ["紙の舟を川に流した", "窓の外で猫が寝ている", "青い傘をさして歩く", "ラジオの音が小さくなる"]
  const lines = [...verse, "", ...verse, "", ...verse, "", "la la la", ...verse.slice(0, 3)]
  const words = page.locator(".sky-lyrics")
  const panel = page.locator("[data-side-panel]")
  const button = (root, name) => root.getByRole("button", { name, exact: true })
  const calls = []
  let state = { state: "absent", done: 0 }
  let full = false
  const answer = (route) => route.fulfill({
    json: { data: { engine_ready: state.state === "ready", languages: [{ id: "ja", download: 51_594_117, size: 75_255_499, ...state }] }, message: "ok" },
  })
  const api = /\/api\/translator/
  const engine = "**/translator/bergamot-translator.js"
  await page.route(api, async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/translator", "")
    const method = route.request().method()
    if (path === "/engine" || path.startsWith("/ja/files/")) {
      calls.push(path)
      return route.fulfill({ body: path.split("/").at(-1), contentType: "application/octet-stream" })
    }
    if (method !== "GET") calls.push(`${method} ${path}`)
    if (method === "POST") state = full ? { state: "failed", reason: "disk_full", done: 0, here: 40_000_000 } : { state: "loading", done: 0 }
    else if (method === "DELETE") state = { state: "absent", done: 0 }
    else if (state.state === "loading") state = state.done >= 0.8 ? { state: "ready", done: 1 } : { state: "loading", done: state.done + 0.4 }
    return answer(route)
  })
  await page.route(engine, (route) => route.fulfill({ body: PRETENDED_ENGINE, contentType: "text/javascript" }))
  writeFileSync(beside, lines.map((l, i) => `[00:${String(i * 3).padStart(2, "0")}.00]${l}`).join("\n"), { flag: "wx" })
  writeFileSync(english, "[00:00.00]The paper boat goes down the river\n[00:04.00]And the cat is asleep", { flag: "wx" })
  writeFileSync(untimed, Array(10).fill(verse.join("\n")).join("\n\n"), { flag: "wx" })
  try {
    await playQueue(page, [lib.get("len_300s.flac")])
    await page.getByRole("button", { name: "Open Now Playing" }).press("Enter")
    await sleep(900)
    await page.getByRole("button", { name: "Open lyrics" }).click()
    await button(words, "Show translation").waitFor()
    // the last verse: all the others grow above it
    await words.locator(".sky-lines button").nth(13).click()
    await page.evaluate(() => window.__auroraTest.player.setState({ isPlaying: false }))
    await sleep(1200)
    const middle = (root) => page.locator(`${root} button[aria-current="true"]`).evaluate((el) => {
      const box = el.getBoundingClientRect()
      return Math.round(box.top + box.height / 2)
    })
    const stood = await middle(".sky-lyrics")
    const place = await button(words, "Show translation").boundingBox()

    await button(words, "Show translation").click()
    await words.getByText("To translate Japanese, Aurora downloads 52 MB once. Nothing is sent.").waitFor()
    check("translation: asking does not move the words", (await middle(".sky-lyrics")) === stood, `${stood} → ${await middle(".sky-lyrics")}`)
    await button(words, "Not now").focus()
    await page.keyboard.press("Enter")
    check("translation: Not now downloads nothing, and the keyboard is back on the button",
      calls.length === 0 && (await page.evaluate(() => document.activeElement.textContent)) === "Show translation", calls.join())

    await page.keyboard.press("Enter")
    await button(words, "Download").focus()
    await page.keyboard.press("Enter")
    await words.getByRole("progressbar").waitFor()
    check("translation: the keyboard stays with the download", await page.evaluate(() => document.activeElement.closest(".translator-ask") !== null))
    await button(words, "Cancel").click()
    await words.getByRole("progressbar").waitFor({ state: "detached" })
    check("translation: Cancel stops it", calls.join() === "POST /ja,DELETE /ja", calls.join())

    await button(words, "Show translation").click()
    await button(words, "Download").click()
    await page.evaluate(() => {
      window.__middles = []
      const look = () => {
        const el = document.querySelector('.sky-lines button[aria-current="true"]')
        const box = el?.getBoundingClientRect()
        if (box) window.__middles.push(Math.round(box.top + box.height / 2))
        window.__looking = requestAnimationFrame(look)
      }
      look()
    })
    await words.locator(".english-line").first().waitFor()
    const first = await words.locator(".english-line").count()
    await page.waitForFunction(() => document.querySelectorAll(".sky-lyrics .english-line").length === 15)
    await sleep(500)
    const middles = await page.evaluate(() => (cancelAnimationFrame(window.__looking), window.__middles))
    check("translation: comes verse by verse, under every line that needs it", first < 15 && (await words.getByRole("button", { name: "la la la" }).locator(".english-line").count()) === 0, `${first} first`)
    check("translation: the engine got the files, once each", calls.slice(3).sort().join() === "/engine,/ja/files/lex,/ja/files/model,/ja/files/vocab"
      && (await words.locator(".english-line").first().textContent()) === "In English this line has 9 signs and goes on for a while",
      `${calls.join()} ${await words.locator(".english-line").first().textContent()}`)
    check("translation: the sung line stays at its place while it comes in", middles.every((m) => Math.abs(m - stood) <= 2), `${stood}: ${Math.min(...middles)} to ${Math.max(...middles)}`)
    check("translation: says once that it can be wrong", (await words.getByText("Translated on this computer. It can be wrong.").count()) === 1)
    check("translation: is read as English", (await words.locator(`.sky-lines [lang="en"]`).count()) === 15)
    const now = await button(words, "Hide translation").boundingBox()
    check("translation: and the button has not moved", now.x === place.x && now.y === place.y, `${place.x},${place.y} → ${now.x},${now.y}`)

    await button(words, "Show pronunciation").click()
    const under = await words.locator(".sky-lines button").first().locator("span").evaluateAll((all) => all.map((el) => el.className))
    check("translation: stands below how it sounds", under.join() === ",latin-line,english-line", under.join())
    await button(words, "Hide pronunciation").click()

    await page.getByRole("button", { name: "Close Now Playing" }).press("Enter")
    await sleep(900)
    await page.getByRole("button", { name: "Open lyrics" }).click()
    await button(panel, "Hide translation").waitFor()
    await panel.locator("button[aria-current]").waitFor()
    await sleep(600)
    check("translation: the choice holds in the panel", (await panel.locator(".english-line").count()) === 15)
    check("translation: nothing is cut off in the panel",
      await panel.locator(".english-line, button").evaluateAll((all) => all.every((el) => el.scrollWidth <= el.clientWidth + 1)))
    // scrolled by hand: the line at the top stays there
    const list = panel.locator(".overflow-y-auto")
    await list.hover()
    await page.mouse.wheel(0, -120)
    await sleep(300)
    const topOf = (at) => list.evaluate((view, at) => {
      const top = view.getBoundingClientRect().top
      const all = [...view.querySelectorAll("button")]
      const line = all[at] ?? all.findLast((el) => el.getBoundingClientRect().top <= top)
      return [all.indexOf(line), Math.round(line.getBoundingClientRect().top - top)]
    }, at)
    const [at, was] = await topOf()
    await button(panel, "Hide translation").press("Enter")
    const [, is] = await topOf(at)
    check("translation: a list scrolled by hand keeps the line at its top", at > 0 && Math.abs(is - was) <= 1, `line ${at}: ${was} → ${is}`)
    await button(panel, "Show translation").click()
    check("translation: is there at once the second time", (await panel.locator(".english-line").count()) === 15 && calls.length === 7, calls.join())

    await playQueue(page, [lib.get("len_20s.flac")])
    await page.evaluate(() => window.__auroraTest.player.setState({ isPlaying: false }))
    await page.waitForFunction(() => document.querySelectorAll("[data-side-panel] [data-line] .english-line").length === 40)
    check("translation: words without times have no sign in the gap between two verses", (await panel.locator("[data-line] svg").count()) === 0)
    await button(panel, "Hide translation").click()
    const read = (at) => list.evaluate((view, at) => {
      const top = view.getBoundingClientRect().top
      const all = [...view.querySelectorAll("[data-line]")]
      const line = all[at] ?? all.findLast((el) => el.getBoundingClientRect().top <= top + 0.5)
      return [all.indexOf(line), line.getBoundingClientRect().top - top]
    }, at)
    await list.evaluate((view) => (view.scrollTop = view.scrollHeight / 3))
    const moved = []
    for (const name of ["Show pronunciation", "Show translation", "Hide pronunciation", "Hide translation"]) {
      await sleep(100)
      const [at, was] = await read()
      await button(panel, name).click()
      moved.push([at, Math.round((await read(at))[1] - was)])
    }
    check("translation: words without times stay where they are read", moved.every(([at, by]) => at > 5 && Math.abs(by) <= 1), JSON.stringify(moved))
    await button(panel, "Show translation").click()
    await list.evaluate((view) => (view.scrollTop = view.scrollHeight))
    await sleep(100)
    await button(panel, "Hide translation").click()
    const left = await list.evaluate((view) => view.scrollHeight - view.clientHeight - view.scrollTop)
    check("translation: and at their end they stay at their end", left <= 1, `${left} from it`)
    await page.getByRole("button", { name: "Close lyrics panel" }).click()

    await page.locator(".night-sidebar").getByRole("button", { name: "Settings", exact: true }).click()
    await page.getByRole("navigation", { name: "Groups of settings" }).getByRole("button", { name: "Connections" }).click()
    const row = page.locator('[data-setting="lyrics-translation"]')
    await row.getByText("75 MB").waitFor()
    await row.getByRole("button", { name: "Remove Japanese" }).click()
    await row.getByText("75 MB").waitFor({ state: "detached" })
    check("translation: Settings removes the files", calls.at(-1) === "DELETE /ja", calls.at(-1))
    await page.getByRole("button", { name: "Open lyrics" }).click()
    await button(panel, "Show translation").waitFor()
    check("translation: and the words stand alone again", (await panel.locator(".english-line").count()) === 0)

    full = true
    await button(panel, "Show translation").click()
    await button(panel, "Download").click()
    await panel.getByText("There is not enough room on the disk.").waitFor()
    await row.getByText("Download not finished, 40 MB").waitFor()
    const before = calls.length
    await button(panel, "Not now").click()
    await row.getByText("Download not finished, 40 MB").waitFor({ state: "detached" })
    check("translation: a full disk gets its room back", calls.slice(before).join() === "DELETE /ja", calls.slice(before).join())

    await playQueue(page, [lib.get("len_45s.flac")])
    await panel.getByText("The paper boat goes down the river").waitFor()
    check("translation: no button for English words", (await panel.getByRole("button", { name: "translation" }).count()) === 0)
    await page.getByRole("button", { name: "Close lyrics panel" }).click()
  } finally {
    for (const path of [beside, english, untimed]) rmSync(path, { force: true })
    await page.unroute(api)
    await page.unroute(engine)
    await page.evaluate(() => {
      window.__auroraTest.settings.getState().setShowTranslation(false)
      window.__auroraTest.settings.getState().setShowPronunciation(false)
    })
  }
}

/** The chosen playlist, smart playlist and tag each carry the one mark, and no other entry does. */
async function sideBarMark({ page }) {
  const made = (await apiCall("POST", "/playlists", { name: `e2e mark ${Date.now()}` })).data
  try {
    await page.reload()
    const side = page.locator(".night-sidebar")
    const chosen = () => side.locator('[aria-current="page"]')
    await side.getByRole("button", { name: made.name }).first().click()
    check("side bar: the open playlist is marked, alone", (await chosen().count()) === 1 && (await chosen().innerText()).includes(made.name))
    // once the colour has arrived
    const fill = async () => (await sleep(400), chosen().evaluate((el) => getComputedStyle(el).backgroundColor))
    const onList = await fill()
    await side.getByRole("button", { name: "Settings", exact: true }).click()
    check("side bar: Settings has the same mark", (await chosen().innerText()).trim() === "Settings" && (await fill()) === onList && onList !== "rgba(0, 0, 0, 0)", onList)
  } finally {
    await apiCall("DELETE", `/playlists/${made.id}`)
  }
}

/** Typing until nothing is found, and back, keeps the field's focus, its place and every letter. */
async function nothingFound({ page }) {
  const main = page.locator("[data-scroll-main]")
  await page.locator(".night-sidebar").getByRole("button", { name: "All Songs", exact: true }).click()
  await main.locator("tbody tr").first().waitFor()
  await page.getByPlaceholder(/^Search titles/).click()
  const state = async () => {
    await sleep(900)
    return page.evaluate(() => {
      const main = document.querySelector("[data-scroll-main]")
      const buttons = [...main.querySelectorAll("button")].filter((b) => !b.disabled).map((b) => b.getAttribute("aria-label") ?? b.textContent.trim())
      return {
        focused: document.activeElement.type === "search" ? document.activeElement.value : null,
        head: main.querySelectorAll("thead").length,
        rows: main.querySelectorAll("tbody tr").length,
        play: buttons.includes("Play"),
        text: main.textContent,
      }
    })
  }
  // where the field stands in every frame; on a page that can show covers it has to stay under them
  const covers = await page.locator(".shelf-room").count()
  await page.evaluate(() => {
    const seen = (window.__fieldTops = new Set())
    const look = () => {
      if (window.__fieldTops !== seen) return
      seen.add(Math.round(document.querySelector(".view-search").getBoundingClientRect().top))
      requestAnimationFrame(look)
    }
    look()
  })
  await page.keyboard.type("Tone", { delay: 80 })
  await page.keyboard.type("qqqq", { delay: 400 })
  const none = await state()
  if (covers) check("nothing found: the covers stay", (await page.locator(".shelf-room").count()) === 1)
  check("nothing found: the field keeps focus and text", none.focused === "Toneqqqq", `${none.focused}`)
  check("nothing found: it says so", none.text.includes("Nothing matches “Toneqqqq”."))
  check("nothing found: no table head and no Play to press", none.head === 0 && !none.play, JSON.stringify([none.head, none.play]))
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Backspace")
    await sleep(400)
  }
  const back = await state()
  check("nothing found: back again with focus and text", back.focused === "Tone", `${back.focused}`)
  check("nothing found: and the songs are there", back.rows > 0 && back.play, JSON.stringify([back.rows, back.play]))
  // emptied at once from nothing found
  await page.keyboard.type("qqqq", { delay: 80 })
  await state()
  await page.getByPlaceholder(/^Search titles/).fill("")
  await state()
  const tops = await page.evaluate(() => {
    const seen = [...window.__fieldTops]
    delete window.__fieldTops
    return seen
  })
  if (covers) check("nothing found: the field never moves", tops.length === 1, tops.join(" → "))
}

/** A search shows the best first, says when nothing is called so, and leaves the list sorted as it was. */
async function searchFinds({ page }) {
  const main = page.locator("[data-scroll-main]")
  await page.locator(".night-sidebar").getByRole("button", { name: "All Songs", exact: true }).click()
  await main.locator("tbody tr").first().waitFor()
  const field = page.getByPlaceholder(/^Search titles/)
  const sorted = () => main.locator("thead [aria-sort]").evaluateAll((heads) => heads.map((h) => `${h.textContent.trim()} ${h.getAttribute("aria-sort")}`).join())
  const before = await sorted()
  const songs = (await apiCall("GET", "/songs?search=Tone&limit=5")).data
  const typed = `${songs[0].title.split(" ").reverse().join(" ")}`
  await field.fill(typed)
  await main.getByLabel("Sort: Best match").waitFor()
  check("search: the words in another order find the song, the best first", (await main.locator("tbody tr").first().innerText()).includes(songs[0].title), typed)
  check("search: no column is marked as sorted", (await sorted()) === "", await sorted())
  await field.fill("Tonne")
  const near = main.getByRole("status").filter({ hasText: "Nothing is called “Tonne”" })
  await near.waitFor()
  check("search: what is written nearly so is offered", (await main.locator("tbody tr").first().innerText()).includes("Tone"))
  await field.fill("")
  await near.waitFor({ state: "detached" })
  await sleep(500)
  check("search: the list has its order back", before !== "" && (await sorted()) === before, `${before} → ${await sorted()}`)
}

/** A busy machine can say "ready to play" and never "ready to play to the end": the next song has to start all the same. */
async function lateReady({ page, lib }) {
  await page.evaluate(() => {
    HTMLMediaElement.prototype.addEventListener = function (type, ...rest) {
      if (type !== "canplaythrough" || this.readyState === 0) EventTarget.prototype.addEventListener.call(this, type, ...rest)
    }
  })
  const songs = [lib.get("tone_16_44.flac"), lib.get("len_20s.flac")]
  await setRepeat(page, "none")
  await setCrossfade(page, 0)
  await playQueue(page, songs)
  const heard = maxSeekBySong(await sample(page, 9000))
  check("late ready: the first song plays", heard.get(songs[0].id) > 3, `${heard.get(songs[0].id)}`)
  check("late ready: the next one starts too", heard.get(songs[1].id) > 1, `${heard.get(songs[1].id)}, ${JSON.stringify(await readState(page))}`)
  await page.reload()
}

/** Play pressed while the song from last time is still loading; also play, pause and play again in that time. */
async function earlyPlay({ page, lib }) {
  await setRepeat(page, "none")
  await playQueue(page, [lib.get("len_20s.flac"), lib.get("tone_16_44.flac")])
  await sleep(1600)
  await page.evaluate(() => window.__auroraTest.player.getState().togglePlay())
  const slow = async (route) => { await sleep(1500); await route.continue().catch(() => {}) }
  await page.route("**/stream*", slow)
  for (const presses of [1, 3]) {
    await page.reload()
    await page.waitForFunction(() => window.__auroraTest?.player.getState().currentSong)
    // where the sound itself starts, each time it does
    const place = await page.evaluate(() => {
      const node = window.Howler._howls.at(-1)._sounds[0]._node
      window.__starts = []
      node.addEventListener("playing", () => window.__starts.push(node.currentTime))
      return window.__auroraTest.player.getState().seek
    })
    for (let i = 0; i < presses; i++) {
      await page.evaluate(() => window.__auroraTest.player.getState().togglePlay())
      await sleep(120)
    }
    if (presses === 1) {
      const [gap, disc, bare] = await haloAt(page, [26.5, 19, 40])
      const far = (c, d) => c.reduce((sum, v, i) => sum + Math.abs(v - d[i]), 0)
      check("early play: the halo round a waiting Play button touches it", far(gap, bare) > far(disc, bare) / 4, `beside it ${gap}, button ${disc}, bar ${bare}`)
    }
    const pressed = Date.now()
    const on = (place) => window.__auroraTest.player.getState().seek > place + 0.5 && window.Howler._howls.filter((h) => h.playing()).length === 1
    const came = await page.waitForFunction(on, place, { timeout: 15_000 }).then(() => true, () => false)
    const now = JSON.stringify({ ...(await readState(page)), place, starts: await page.evaluate(() => window.__starts), afterMs: Date.now() - pressed })
    const name = `early play, ${presses} press${presses > 1 ? "es" : ""}`
    check(`${name}: the song starts once it is there`, came, now)
    check(`${name}: at its place, not at 0 first`, await page.evaluate((place) => window.__starts.length > 0 && window.__starts.every((s) => s > place - 0.2), place), now)
    await page.evaluate(() => window.__auroraTest.player.getState().togglePlay())
  }
  await page.unroute("**/stream*", slow)
}

/** Sort and headings of a folder order that folder, its Play follows, and All Songs keeps its own order. */
async function sortHere({ page }) {
  const side = page.locator(".night-sidebar")
  const go = (name) => side.getByRole("button", { name, exact: true }).click()
  const main = page.locator("[data-scroll-main]")
  const titles = () => main.locator("tbody tr").evaluateAll((rows) => rows.slice(0, 5).map((r) => r.querySelector('[aria-label^="More for "]').getAttribute("aria-label").slice(9)))
  const settle = () => sleep(700)
  await page.reload()
  await go("All Songs"); await main.locator("tbody tr").first().waitFor(); await settle()
  const library = (await titles()).join()
  await go("Folders"); await main.locator("tbody tr").first().waitFor(); await settle()
  const up = await titles()
  await main.locator("thead").getByText("Title", { exact: true }).click(); await settle()
  const down = await titles()
  check("sort: a heading turns the folder's list around", down[0] !== up[0] && down[0].localeCompare(up[0]) > 0, `${up[0]} → ${down[0]}`)
  await page.getByRole("button", { name: "Play Folder" }).click(); await sleep(900)
  const first = await page.evaluate(() => window.__auroraTest.player.getState().currentSong?.title)
  check("sort: and Play starts with its first song", first === down[0], `${first}`)
  await go("All Songs"); await main.locator("tbody tr").first().waitFor(); await settle()
  await main.evaluate((el) => (el.scrollTop = 0)); await settle()
  check("sort: All Songs keeps its own order", (await titles()).join() === library, `${await titles()}`)
}

/** A long folder shows its first songs before the rest has come, and Play means all of them. */
async function folderFirst({ page }) {
  const main = page.locator("[data-scroll-main]")
  const queue = () => page.evaluate(() => window.__auroraTest.player.getState().queue.length)
  const play = page.getByRole("button", { name: "Play Folder" })
  let free, fail = false
  let held = new Promise((done) => (free = done))
  const url = /\/api\/folders\/songs\?/
  await page.route(url, async (route) => {
    const asked = new URL(route.request().url())
    // the first answer holds three songs, as if the folder had thousands
    if (asked.searchParams.get("limit") === "200") {
      asked.searchParams.set("limit", "3")
      return route.continue({ url: asked.href })
    }
    await held
    await (fail ? route.fulfill({ status: 500, json: { detail: "disk gone" }, headers: { "Access-Control-Allow-Origin": "*" } }) : route.continue())
  })
  const open = async () => {
    await page.reload()
    await page.evaluate(() => window.__auroraTest.player.getState().stop())
    await page.locator(".night-sidebar").getByRole("button", { name: "Folders", exact: true }).click()
    await main.locator("tbody tr.song-row").first().waitFor()
  }
  await open()
  const head = page.locator(".night-main")
  const all = Number((await head.getByText(/^\d+ songs$/).first().innerText()).split(" ")[0])
  check("long folder: the first songs are here, the count is of all", (await main.locator("tbody tr.song-row").count()) === 3 && all > 3, `${all}`)
  await play.click()
  await sleep(300)
  check("long folder: Play waits for the rest", (await queue()) === 0 && (await play.getAttribute("aria-busy")) === "true")
  free()
  await sleep(900)
  check("long folder: and then plays all of them", (await queue()) === all && (await play.getAttribute("aria-busy")) === null, `${await queue()} of ${all}`)
  held = new Promise((done) => (free = done))
  fail = true
  await open()
  free()
  await main.getByRole("button", { name: /try again/i }).waitFor()
  check("long folder: when the rest fails, no count and no songs stay", (await head.getByText(/^\d+ songs?$/).count()) === 0 && (await main.locator("tbody tr.song-row").count()) === 0)
  await page.unroute(url)
}

/** A year and a month in what was heard, and its picture. */
async function lookingBack({ page, lib }) {
  const now = Math.floor(Date.now() / 1000)
  await apiCall("POST", `/songs/${lib.get("len_300s.flac").id}/played`, { started_at: now - 400, listened_ms: 300_000 })
  await page.reload()
  const main = page.locator("[data-scroll-main]")
  await page.locator(".night-sidebar").getByRole("button", { name: "History", exact: true }).click()
  await main.getByRole("button", { name: "Looking back" }).click()
  const said = main.locator(".back-say")
  await said.waitFor()
  check("looking back: how long it was", /^You listened for \d+ (minute|hour)/.test(await said.innerText()), await said.innerText())
  check("looking back: this year stands over it", (await main.locator("h1").innerText()) === String(new Date().getFullYear()))
  check("looking back: songs, albums and artists", (await main.locator(".back-lists section").count()) === 3 && (await main.locator(".back-row").count()) >= 3)
  await shot(page, "looking-back")
  const month = main.locator(".rays button").first()
  const named = (await month.getAttribute("aria-label")).split(":")[0]
  await month.click()
  await main.getByRole("heading", { level: 1, name: new RegExp(named) }).waitFor()
  check("looking back: a press on a month opens it", (await main.locator(".rays").first().locator("li").count()) >= 28, named)
  const [picture] = await Promise.all([page.waitForEvent("download"), main.getByRole("button", { name: "Save picture" }).click()])
  check("looking back: the picture is a file", /^Aurora .+\.png$/.test(picture.suggestedFilename()) && statSync(await picture.path()).size > 50_000, picture.suggestedFilename())
  await page.keyboard.press("Escape")
  await main.getByRole("heading", { level: 1, name: "History" }).waitFor()
  await main.locator("[data-at]").first().waitFor()
  check("looking back: Escape goes back to the plays", true)
}

/** Under a playlist stand songs that go with it, and why; a press puts one into it. */
async function goesWithPlaylist({ page, lib }) {
  const songs = ["len_300s.flac", "len_45s.flac", "len_20s.flac"].map((file) => lib.get(file))
  const made = []
  for (const [name, list] of [["e2e rain", songs], ["e2e drive", songs.slice(0, 2)]]) {
    made.push((await apiCall("POST", "/playlists", { name })).data.id)
    for (const song of list) await apiCall("POST", `/playlists/${made.at(-1)}/songs`, { song_id: song.id })
  }
  await page.reload()
  await page.locator(".night-sidebar").getByText("e2e drive", { exact: true }).click()
  const goes = page.getByRole("region", { name: "Goes with this playlist" })
  const row = goes.locator("li").filter({ hasText: "Also in e2e rain" })
  await row.waitFor()
  check("goes with: one that stands beside them in another list, and says so", (await row.locator("b").innerText()) === songs[2].title)
  check("goes with: none that is there already", (await goes.getByText(songs[0].title, { exact: true }).count()) === 0)
  await shot(page, "goes-with")
  await row.getByRole("button", { name: `Add ${songs[2].title} to this playlist` }).click()
  await row.waitFor({ state: "detached" })
  const there = (await apiCall("GET", `/playlists/${made[1]}`)).data.songs.map((song) => song.id)
  check("goes with: a press puts it into the playlist", there.length === 3 && there[2] === songs[2].id, JSON.stringify(there))
  for (const id of made) await apiCall("DELETE", `/playlists/${id}`)
}

/** History takes a new listen while it is open, keeps the place, and says how little was heard. */
async function historyLive({ page, lib }) {
  const long = lib.get("len_300s.flac")
  await page.reload()
  await setCrossfade(page, 0)
  const main = page.locator("[data-scroll-main]")
  const rows = main.locator("[data-at]")
  // enough older plays that the list scrolls
  const now = Math.floor(Date.now() / 1000)
  for (let i = 0; i < 30; i++) await apiCall("POST", `/songs/${long.id}/played`, { started_at: now - 3600 - i * 400, listened_ms: 200_000 })
  await page.reload()
  await page.locator(".night-sidebar").getByRole("button", { name: "History", exact: true }).click()
  await rows.first().waitFor()
  await sleep(700)
  await main.evaluate((el) => (el.scrollTop = 700))
  await sleep(500)
  const seen = () => main.evaluate((el) => {
    const top = el.getBoundingClientRect().top + 300
    const row = [...el.querySelectorAll("[data-at]")].find((r) => r.getBoundingClientRect().top >= top)
    return row && Math.round(row.getBoundingClientRect().top)
  })
  const stood = await seen()
  await playQueue(page, [long])
  await page.waitForFunction(() => window.__auroraTest.player.getState().seek > 4, null, { timeout: 20_000 })
  await page.evaluate(() => window.__auroraTest.player.getState().stop())
  await sleep(800)
  const after = await seen()
  check("history: a new listen does not move the lines being read", Math.abs(after - stood) <= 1, `${stood} → ${after}`)
  await main.evaluate((el) => (el.scrollTop = 0))
  await sleep(500)
  const first = await rows.first().textContent()
  check("history: it stands on top, with how much was heard", /0:0[3-7] of 5:00/.test(first), first)
  const times = await rows.locator(".w-\\[72px\\]").evaluateAll((els) => els.map((el) => ({ text: el.textContent, fits: el.scrollWidth <= el.clientWidth, high: el.offsetHeight })))
  check("history: the times are written as the language does, each on one line",
    times.length > 3 && times.every((t) => /^\d{1,2}:\d\d [AP]M$/.test(t.text) && t.fits && t.high < 24), JSON.stringify(times.slice(0, 3)))

  await main.getByRole("button", { name: "Columns" }).click()
  const columns = page.getByRole("dialog", { name: "Columns", exact: true })
  for (const name of ["Album", "Type"]) await columns.getByRole("checkbox", { name, exact: true }).click()
  await page.keyboard.press("Escape")
  await columns.waitFor({ state: "detached" })
  const heads = await main.locator(".history-heads > span").evaluateAll((els) => els.map((el) => [el.textContent, Math.round(el.getBoundingClientRect().left)]))
  const under = await rows.first().evaluate((el) => [...el.children].map((c) => Math.round(c.getBoundingClientRect().left)))
  check("history: the chosen columns stand under their names", heads.length === 2 && heads.every(([, left]) => under.includes(left)), `${JSON.stringify(heads)} ${under}`)
  await shot(page, "history-columns")
}

/** A playlist's own fade, and a save that does not speak of the fade. */
async function playlistFade({ page, lib }) {
  const name = `Fade ${Date.now() % 10000}`
  const { data } = await apiCall("POST", "/playlists", { name, color: "#a78bfa" })
  await apiCall("POST", `/playlists/${data.id}/songs`, { song_id: lib.get("len_45s.flac").id })
  const read = async () => (await apiCall("GET", `/playlists/${data.id}`)).data
  await page.reload()
  await page.locator(".night-sidebar").getByText(name, { exact: true }).click()
  const open = () => page.getByRole("button", { name: /^Between songs/ }).click()
  const dialog = page.getByRole("dialog")
  const save = async () => {
    await dialog.getByRole("button", { name: "Save" }).click()
    await dialog.waitFor({ state: "hidden" })
    await sleep(500)
  }
  await page.getByRole("button", { name: /^Between songs/ }).waitFor()
  const seen = (label) => page.getByRole("button", { name: label }).first().isVisible()
  check("playlist: the fade and Delete stand in the head of a small window", (await seen(/^Between songs/)) && (await seen("Delete playlist")),
    `${page.viewportSize()?.width}`)
  await open()
  await dialog.getByLabel("Name").fill(`${name} b`)
  await save()
  check("playlist: renaming leaves the fade to Settings", (await read()).crossfade_enabled === null, JSON.stringify(await read()))
  await open()
  await dialog.getByText("Own", { exact: true }).click()
  await dialog.getByRole("slider", { name: "Length of the fade" }).fill("7")
  await dialog.getByText("Late", { exact: true }).click()
  await save()
  const own = await read()
  check("playlist: its own length and shape are kept, and the color it had stays",
    own.crossfade_enabled === 1 && own.crossfade_duration_s === 7 && own.crossfade_curve === "lagged" && own.color === "#a78bfa",
    JSON.stringify(own))
  check("playlist: the head says so", (await page.getByRole("button", { name: "Between songs: Fade 7 s" }).count()) === 1)
  await open()
  await dialog.getByText("As in Settings", { exact: true }).click()
  await save()
  check("playlist: back to Settings", (await read()).crossfade_enabled === null && (await read()).crossfade_duration_s === null)
  await apiCall("DELETE", `/playlists/${data.id}`)
}

/** Tidy up tags: the ones that repeat a genre are ticked, and Undo brings them back. */
async function tidyTags({ page, lib }) {
  const song = lib.get("len_45s.flac")
  const genre = (await apiCall("GET", `/songs/${song.id}`)).data.genre.toLowerCase()
  await apiCall("POST", `/songs/${song.id}/tags`, { tag_names: [genre, "e2e own tag"] })
  const names = async () => (await apiCall("GET", "/tags")).data.map((t) => t.name)
  await page.reload()
  await page.locator(".night-sidebar").getByRole("button", { name: "Settings", exact: true }).click()
  await page.getByRole("searchbox").fill("tidy")
  await page.locator('[data-setting="tags-tidy"]').getByRole("button", { name: "Tidy up", exact: true }).click()
  const dialog = page.getByRole("dialog")
  const box = (name) => dialog.getByRole("checkbox", { name: new RegExp(`^${name}`) })
  check("tags: the genre tag is ticked, one's own is not",
    (await box(genre).isChecked()) && !(await box("e2e own tag").isChecked()))
  await dialog.getByRole("button", { name: /^Remove \d+ tags?$/ }).click()
  await sleep(800)
  check("tags: it is gone, one's own stays", !(await names()).includes(genre) && (await names()).includes("e2e own tag"))
  await page.getByRole("button", { name: "Undo" }).click()
  await sleep(800)
  check("tags: Undo brings it back with its song",
    (await apiCall("GET", `/songs/${song.id}`)).data.tags.includes(genre))
}

/** What was made in Aurora goes into a file, and comes back from it after a look at what it adds. */
async function libraryFile({ page, lib }) {
  const song = lib.get("len_45s.flac")
  const name = "e2e taken along"
  const made = (await apiCall("POST", "/playlists", { name })).data.id
  await apiCall("POST", `/playlists/${made}/songs`, { song_id: song.id })
  await apiCall("POST", `/songs/${song.id}/tags`, { tag_names: ["e2e along"] })
  await page.reload()
  await page.locator(".night-sidebar").getByRole("button", { name: "Settings", exact: true }).click()
  await page.getByRole("searchbox").fill("another device")
  const setting = (id) => page.locator(`[data-setting="${id}"]`)
  const [file] = await Promise.all([page.waitForEvent("download"), setting("library-save").getByRole("button", { name: "Save" }).click()])
  check("library file: it is saved", /^Aurora library \d{4}-\d\d-\d\d\.json$/.test(file.suggestedFilename()), file.suggestedFilename())
  const path = await file.path()

  const choose = async () => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), setting("library-open").getByRole("button", { name: "Choose a file" }).click()])
    await chooser.setFiles({ name: "library.json", mimeType: "application/json", buffer: readFileSync(path) })
  }
  const dialog = page.getByRole("dialog")
  await choose()
  await dialog.getByText("You have all of it").waitFor()
  check("library file: where it is from it adds nothing", true)
  await dialog.getByRole("button", { name: "Done" }).click()
  await dialog.waitFor({ state: "detached" })

  await apiCall("DELETE", `/playlists/${made}`)
  const tag = (await apiCall("GET", "/tags")).data.find((t) => t.name === "e2e along")
  await apiCall("DELETE", `/tags/${tag.id}`)
  await choose()
  await dialog.getByText("This comes into your library").waitFor()
  const lines = await dialog.locator("li").allInnerTexts()
  check("library file: it says what is missing here", lines.join() === "1 playlist with 1 song,1 tag on your songs", lines.join())
  check("library file: a look changes nothing", !(await apiCall("GET", "/playlists")).data.some((p) => p.name === name))
  await shot(page, "library-file")
  await dialog.getByRole("button", { name: "Bring it in" }).click()
  await dialog.waitFor({ state: "detached" })
  await page.locator(".night-sidebar").getByText(name, { exact: true }).waitFor()
  const back = (await apiCall("GET", "/playlists")).data.find((p) => p.name === name)
  const songs = (await apiCall("GET", `/playlists/${back.id}`)).data.songs
  check("library file: the playlist and the tag are back", songs.length === 1 && songs[0].id === song.id && songs[0].tags.includes("e2e along"), JSON.stringify(songs.map((s) => [s.title, s.tags])))
  await apiCall("DELETE", `/playlists/${back.id}`)
}

/** The covers stay above a list however far it is scrolled, rows end under the headings, and a press on a cover plays
 *  that song. */
async function stageStays() {
  const { browser, page } = await openApp({ gpu: true })
  try {
    await stageChecks(page)
    await coversChangePlaces(page)
  } finally {
    await browser.close()
  }
}

/** A song moved in the queue: its cover goes to the new place, it does not jump there. */
async function coversChangePlaces(page) {
  // the checks before end on the song page
  if (await page.locator("html[data-night-now]").count()) await pressBar(page, "Close")
  await sleep(900)
  const lib = await songsByFile()
  const songs = ["len_300s.flac", "len_45s.flac", "len_20s.flac", "tone_16_44.flac"].map((f) => lib.get(f))
  await playQueue(page, songs)
  await page.getByRole("button", { name: "Pause", exact: true }).click()
  await page.locator(".night-sidebar").getByRole("button", { name: "All Songs", exact: true }).click()
  await page.locator("[data-scroll-main]").evaluate((el) => (el.scrollTop = 0))
  await sleep(1500)
  if (!(await page.locator(".shelf-room").count())) return
  await page.evaluate(() => {
    window.__covers = []
    window.__auroraTest.stage.onFrame((f) => window.__covers.push(f.shelf.map((c) => [c.index, c.x])))
  })
  await sleep(300)
  const x = (frame, index) => frame.find(([i]) => i === index)?.[1]
  const before = await page.evaluate(() => window.__covers.at(-1))
  await page.evaluate(() => {
    window.__covers = []
    window.__auroraTest.player.getState().reorderQueue(1, 2)
  })
  await sleep(900)
  const frames = await page.evaluate(() => window.__covers)
  const [from, to, front] = [x(before, 1), x(before, 2), x(before, 0)]
  const way = frames.map((f) => x(f, 2)).filter((v) => v !== undefined)
  const between = way.filter((v) => v > from + 5 && v < to - 5).length
  check("stage: a moved song's cover goes to its new place", between >= 3 && Math.abs(way.at(-1) - to) < 2,
    `${Math.round(from)} → ${Math.round(to)}, ${between} frames on the way, ends at ${Math.round(way.at(-1))}`)
  check("stage: and the current song stays in front", frames.every((f) => x(f, 0) === undefined || Math.abs(x(f, 0) - front) < 2))
}

/** The colours at these distances from the middle of the waiting Play button, with its halo at its largest. */
async function haloAt(page, distances) {
  const halo = page.locator(".night-pp .star-buffering")
  await halo.waitFor({ timeout: 2000 })
  const box = await page.locator(".night-pp").boundingBox()
  await halo.evaluate((el) => {
    const [pulse] = el.getAnimations()
    pulse.pause()
    pulse.currentTime = 750
  })
  const clip = { x: box.x + box.width / 2 - 45, y: box.y + box.height / 2 - 45, width: 90, height: 90 }
  const png = (await page.screenshot({ clip })).toString("base64")
  return page.evaluate(async ([data, all]) => {
    const image = new Image()
    image.src = `data:image/png;base64,${data}`
    await image.decode()
    const canvas = document.createElement("canvas")
    canvas.width = image.width
    canvas.height = image.height
    const paint = canvas.getContext("2d")
    paint.drawImage(image, 0, 0)
    // up and to the left, where no other button is
    return all.map((d) => [...paint.getImageData(45 - d * Math.SQRT1_2, 45 - d * Math.SQRT1_2, 1, 1).data].slice(0, 3))
  }, [png, distances])
}

/** How much of two pictures is not alike, 0..1. */
const differing = (page, ...pictures) => page.evaluate(async (all) => {
  const [one, two] = await Promise.all(all.map(async (png) => {
    const image = new Image()
    image.src = `data:image/png;base64,${png}`
    await image.decode()
    const canvas = document.createElement("canvas")
    canvas.width = image.width
    canvas.height = image.height
    const paint = canvas.getContext("2d")
    paint.drawImage(image, 0, 0)
    return paint.getImageData(0, 0, image.width, image.height).data
  }))
  let other = 0
  for (let i = 0; i < one.length; i += 4) if (Math.abs(one[i] - two[i]) + Math.abs(one[i + 1] - two[i + 1]) + Math.abs(one[i + 2] - two[i + 2]) > 60) other++
  return other / (one.length / 4)
}, pictures.map((b) => b.toString("base64")))

async function stageChecks(page) {
  await setCrossfade(page, 0)
  await page.setViewportSize({ width: 1440, height: 900 })
  for (let i = (await apiCall("GET", "/songs?limit=1000")).data.filter((s) => s.title.startsWith("e2e room ")).length; i < 30; i++) {
    await apiCall("POST", "/songs", { title: `e2e room ${i}`, artist: "E2e Room" })
  }
  await page.reload()
  await page.evaluate(() => window.__auroraTest.player.getState().clearQueue())
  await page.reload()
  await page.locator(".night-sidebar").getByRole("button", { name: "All Songs", exact: true }).click()
  const main = page.locator("[data-scroll-main]")
  await main.locator("tbody tr").first().waitFor()
  await sleep(600)
  if (!(await page.locator(".shelf-room").count())) return console.log("SKIP stage: no 3D graphics here")
  await main.evaluate((el) => (el.scrollTop = 900))
  await sleep(900)
  const room = () => page.evaluate(() => {
    const top = (q) => document.querySelector(q).getBoundingClientRect()
    const head = top(".shelf-head")
    const front = top(".shelf-front")
    return { room: head.top, heading: top("thead th.song-head").top - head.bottom, front: [front.top, front.bottom, front.width] }
  })
  const stuck = await room()
  check("stage: after scrolling, room for the covers stays over the head", stuck.room >= 150, `${stuck.room}`)
  check("stage: the column headings stand under the title", Math.abs(stuck.heading) < 1, `${stuck.heading}`)
  check("stage: the front cover is in sight and can be pressed", stuck.front[0] >= 0 && stuck.front[1] <= stuck.room && stuck.front[2] > 60, `${stuck.front}`)
  const hidden = await page.evaluate(() => {
    const box = document.querySelector("[data-scroll-main]").getBoundingClientRect()
    return !!document.elementFromPoint(box.left + 200, 40)?.closest("tbody")
  })
  check("stage: no row can be pressed above the head", !hidden)
  // the same place with the rows and without them: right after the headings have come to rest, and far down
  for (const top of [120, 900]) {
    await main.evaluate((el, to) => (el.scrollTop = to), top)
    await sleep(900)
    const over = await page.evaluate(() => {
      const box = document.querySelector("[data-scroll-main]").getBoundingClientRect()
      return { x: box.x, y: 0, width: box.width - 12, height: document.querySelector("thead th.song-head").getBoundingClientRect().bottom }
    })
    const withRows = await page.screenshot({ clip: over })
    await page.evaluate(() => (document.querySelector("tbody").style.opacity = "0"))
    await sleep(100)
    const without = await page.screenshot({ clip: over })
    await page.evaluate(() => (document.querySelector("tbody").style.opacity = ""))
    const other = await differing(page, withRows, without)
    check(`stage: scrolled by ${top}, no row shows above the column headings`, other < 0.002, `${(other * 100).toFixed(2)} % differs`)
  }
  await main.evaluate((el) => (el.scrollTop = 1400))
  await sleep(600)
  check("stage: scrolling on moves nothing of it", JSON.stringify(await room()) === JSON.stringify(stuck))
  const name = async (locator) => (await locator.getAttribute("aria-label")).replace(/^Play (.*) by .*/, "$1")
  const front = page.locator(".shelf-front")
  const first = await name(front)
  // the songs with a file are the tones, at the end of the alphabet
  await main.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await sleep(600)
  const row = main.locator("tbody tr[data-at]").filter({ hasText: "Tone " }).first()
  const pointed = (await row.locator('[aria-label^="More for "]').getAttribute("aria-label")).slice(9)
  await row.hover()
  await sleep(900)
  check("stage: nothing loaded, the row under the pointer comes to the front, far down too", (await name(front)) === pointed && pointed !== first, `${await name(front)}, pointed at ${pointed}`)
  const current = () => page.evaluate(() => window.__auroraTest.player.getState().currentSong?.title)
  await front.click()
  await sleep(1200)
  check("stage: a press on the front cover plays its song", (await current()) === pointed, `${await current()}`)
  check("stage: and the page stays", (await page.locator("html[data-night-now]").count()) === 0)
  await main.locator("tbody tr[data-at]").last().hover()
  await sleep(600)
  check("stage: something loaded, pointing turns nothing", (await front.getAttribute("aria-label")) === "Open the song page")
  const beside = page.locator(".shelf-cover:visible").nth(1)
  const at = Number(await beside.getAttribute("data-song"))
  const next = await page.evaluate((i) => window.__auroraTest.player.getState().queue[i].title, at)
  await beside.click()
  await sleep(1200)
  check("stage: a press on a cover beside it jumps to that song", (await current()) === next, `${await current()}, pressed ${next}`)
  await front.focus()
  await page.keyboard.press("ArrowRight")
  await sleep(700)
  const turned = await name(front)
  await page.keyboard.press("Enter")
  await sleep(1200)
  check("stage: arrows turn, Enter plays", (await current()) === turned, `${await current()}, turned to ${turned}`)
  await front.click()
  await sleep(1200)
  check("stage: a press on the song that plays opens the song page", (await page.locator("html[data-night-now]").count()) === 1)
  await page.evaluate(() => window.__auroraTest.player.getState().clearQueue())
}

/** The page of a playlist takes a song of the server for what it is. */
async function playServedFromPlaylist(page, song, name) {
  const title = `e2e served ${Date.now()}`
  const { data: list } = await apiCall("POST", "/playlists", { name: title })
  try {
    await apiCall("POST", `/playlists/${list.id}/songs`, { song_id: song.id })
    await page.evaluate(() => window.__auroraTest.player.getState().clearQueue())
    await page.reload()
    await page.locator(".night-sidebar").getByText(title, { exact: true }).click()
    const row = page.locator(`[data-scroll-main] tr[data-song-id="${song.id}"]`)
    await row.waitFor()
    check("own-server: a playlist names the server on its songs", (await row.innerText()).includes(name))
    await page.waitForFunction((id) => document.querySelector(`tr[data-song-id="${id}"] img[src*="/api/servers/"]`)?.naturalWidth > 0, song.id)
    await page.locator("[data-scroll-main] header").getByRole("button", { name: "Play", exact: true }).click()
    await sleep(2500)
    const state = await readState(page)
    check("own-server: and plays them, with their cover", state.songId === song.id && state.isPlaying && state.seek > 1, JSON.stringify(state))
  } finally {
    await apiCall("DELETE", `/playlists/${list.id}`)
  }
}

/** Its songs in the menu, with a tag, one after the other, sought through, and after the server has gone. */
async function playOwnServer(page, fake, id, name) {
  // or the browser plays what it has kept, and nothing is learnt about the server
  const net = await page.context().newCDPSession(page)
  await net.send("Network.enable")
  await net.send("Network.setCacheDisabled", { cacheDisabled: true })
  const theirs = async () => (await apiCall("GET", `/songs?source=server:${id}&limit=10`)).data
  const songs = await theirs()
  const [long, , short] = [1, 2, 3].map((n) => songs.find((s) => s.title === `Server song ${n}`))
  const current = () => page.evaluate(() => window.__auroraTest.player.getState().currentSong?.id)

  await page.locator("tbody tr").filter({ hasText: "Server song 1" }).click({ button: "right" })
  const menu = page.getByRole("menu")
  const offered = await menu.getByRole("menuitem").allInnerTexts()
  check("own-server: its menu offers tags, playlists and its words, and nothing about a file",
    offered.some((t) => t.startsWith("Tags")) && offered.some((t) => t.startsWith("Edit details"))
      && !offered.some((t) => /Delete from library|Show folder/.test(t)), offered.join())
  await page.keyboard.press("Escape")

  await apiCall("POST", `/songs/${long.id}/tags`, { tag_names: ["e2e served"] })
  check("own-server: it takes a tag", (await theirs()).find((s) => s.id === long.id).tags.includes("e2e served"))

  for (const xfade of [0, 3]) {
    const tag = `own-server: crossfade ${xfade}`
    await page.evaluate(() => window.__auroraTest.player.getState().stop())
    await setCrossfade(page, xfade)
    await playQueue(page, [short, long])
    const samples = []
    for (const end = Date.now() + short.duration * 1000 + 3000; Date.now() < end; await sleep(100)) {
      const ready = await page.evaluate((next) => window.Howler._howls.some((h) =>
        h._src.includes(`/songs/${next}/remote-stream`) && h.state() === "loaded" && !h.playing()), long.id)
      samples.push({ ...(await readState(page)), ready })
    }
    check(`${tag}: the second song plays on`, samples.at(-1).songId === long.id && samples.at(-1).isPlaying && samples.at(-1).seek > 1, JSON.stringify(samples.at(-1)))
    // a fade starts it from the store's change; without one it has to be there already
    if (!xfade) check(`${tag}: and was loaded before it was due`, samples.some((s) => s.ready && s.songId === short.id))
    const most = Math.max(...samples.map((s) => s.playingHowls))
    check(`${tag}: ${xfade ? "both sound during the fade" : "one after the other"}`, xfade ? most === 2 : samples.at(-1).playingHowls === 1, `at most ${most}`)
  }

  await setCrossfade(page, 0)
  await page.evaluate(() => window.__auroraTest.player.getState().stop())
  await playQueue(page, [long])
  await sleep(1500)
  await page.locator('input[type="range"][aria-label="Seek"]').first().evaluate((input) => input.focus())
  for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowRight")
  await sleep(1500)
  const sought = await readState(page)
  check("own-server: seeking goes on from there", sought.isPlaying && sought.seek > 11, `seek ${sought.seek.toFixed(1)}`)

  const middle = songs.find((s) => s.title === "Server song 2")
  await page.evaluate(() => window.__auroraTest.player.getState().stop())
  fake.cutNext(3000)
  await playQueue(page, [middle, short])
  // the third that came is fifteen seconds of it
  const through = await sample(page, 32_000)
  const last = through.at(-1)
  check("own-server: after a short loss of the network the song goes on", last.songId === middle.id && last.isPlaying && last.seek > 20, JSON.stringify(last))
  check("own-server: from where it was, not from its start", through.every((s, i) => !i || s.seek >= through[i - 1].seek - 1), `longest stand ${longestFreeze(through)} ms`)
  check("own-server: without a word", (await page.getByText(`Cannot reach "${name}"`).count()) === 0 && (await page.getByText("Failed to load").count()) === 0)

  await page.evaluate(() => window.__auroraTest.player.getState().stop())
  await fake.gone()
  await playQueue(page, [long, short, long])
  await page.getByText(`Cannot reach "${name}"`).first().waitFor()
  await sleep(5000)
  const after = await readState(page)
  check("own-server: a server that is gone stops the playing after two songs", !after.isPlaying && after.queueIndex === 1, JSON.stringify(after))
  check("own-server: with one message", (await page.getByText(`Cannot reach "${name}"`).count()) <= 1)
  check("own-server: and no other", (await page.getByText("Failed to load").count()) === 0)

  await fake.back()
  await page.evaluate(() => window.__auroraTest.player.getState().togglePlay())
  await sleep(2500)
  const again = await readState(page)
  check("own-server: once it is back, Play asks for the song again", again.isPlaying && again.seek > 0.5 && (await current()) === short.id, JSON.stringify(again))
  await page.evaluate(() => window.__auroraTest.player.getState().stop())
}

/** A server of the user's own: connecting, what goes wrong, reading again and removing it. */
async function ownServer({ page }) {
  const fake = await fakeSubsonic({ audioDir: AUDIO_DIR })
  const servers = async () => (await apiCall("GET", "/servers")).data
  const openConnections = async () => {
    await page.locator(".night-sidebar").getByRole("button", { name: "Settings", exact: true }).click()
    await page.getByRole("navigation", { name: "Groups of settings" }).getByRole("button", { name: "Connections" }).click()
  }
  const removeMade = await keepServers()
  try {
    await openConnections()
    check("own-server: it is the first part of Connections", (await page.locator(".set-section").first().innerText()).trim() === "Your music server")
    const add = page.locator('[data-setting="server-add"]')
    await add.getByRole("button", { name: "Connect", exact: true }).click()
    const address = add.getByLabel("Address of the server")
    const password = add.getByLabel("Password", { exact: true })
    const send = add.locator("form button.btn-go")

    await address.fill("http://music.example.invalid")
    await add.getByLabel("User name").fill(fake.user)
    await password.fill("wrong")
    await send.click()
    check("own-server: plain http away from home is said first",
      (await add.getByRole("alert").innerText()).includes("travels unprotected") && (await send.innerText()) === "Connect anyway")

    await address.fill(fake.url)
    await password.press("Enter")
    await add.getByRole("alert").waitFor()
    const where = await password.getAttribute("aria-describedby")
    check("own-server: a wrong password is said under the password field",
      where !== null && (await page.locator(`#${where}`).innerText()) === "Wrong user name or password")
    check("own-server: what was typed stays", (await address.inputValue()) === fake.url && (await password.inputValue()) === "wrong")
    check("own-server: and nothing was kept", (await servers()).length === 0)

    await password.fill("right horse")
    await password.press("Enter")
    const row = page.locator('.set-row[data-setting^="server-"]:not([data-setting="server-add"])')
    await row.getByText("3 songs, read").waitFor()
    check("own-server: connected, the count appears", (await row.innerText()).includes("Navidrome · 3 songs, read just now"))
    check("own-server: the fields are gone", (await add.locator("input").count()) === 0)
    const kept = await page.evaluate(() => JSON.stringify({ ...localStorage }))
    check("own-server: the password is not in the window's storage", !kept.includes("right horse"))

    fake.add("tone.mp3")
    await row.getByRole("button", { name: "Look now" }).click()
    await row.getByText("4 songs, read").waitFor()
    check("own-server: Look now finds what is new", true)

    await fake.gone()
    await row.getByRole("button", { name: "Look now" }).click()
    await row.getByText("Cannot reach the server").waitFor()
    check("own-server: a server that is gone is named so, and its songs stay", (await row.innerText()).includes("4 songs"))
    await fake.back()

    fake.changePassword("new horse")
    await row.getByRole("button", { name: "Look now" }).click()
    await row.getByRole("button", { name: "Sign in again" }).click()
    await row.getByLabel("Password", { exact: true }).fill("new horse")
    await row.getByLabel("Password", { exact: true }).press("Enter")
    await row.getByRole("button", { name: "Look now" }).waitFor()
    check("own-server: signing in again reads it again", !(await row.innerText()).includes("no longer works"))

    // the newest first, however many songs the scenarios before have left
    await page.locator(".night-sidebar").getByRole("button", { name: "Recently Added", exact: true }).click()
    const listed = page.locator("tbody tr").filter({ hasText: "Server song 1" })
    await listed.waitFor()
    const [{ name, id }] = await servers()
    check("own-server: the list names the server on its songs", (await listed.innerText()).includes(name))
    const size = page.viewportSize()
    await page.setViewportSize({ width: 1000, height: 640 })
    await sleep(300)
    const title = await listed.getByText("Server song 1", { exact: true }).evaluate((e) => ({ needs: e.scrollWidth, has: e.clientWidth }))
    check("own-server: in a small window its name leaves the title its room", title.has >= title.needs, JSON.stringify(title))
    await page.setViewportSize(size)
    await page.waitForFunction(() => [...document.querySelectorAll('img[src*="/api/servers/"]')].some((i) => i.naturalWidth > 0))
    check("own-server: and shows their cover", true)
    const song = (await apiCall("GET", `/songs?source=server:${id}&limit=10`)).data.find((s) => s.title === "Server song 1")
    await setCrossfade(page, 0)
    await playQueue(page, [song])
    await sleep(2500)
    const state = await readState(page)
    check("own-server: a song of the server plays", state.isPlaying && state.seek > 1, `seek ${state.seek}`)
    await playServedFromPlaylist(page, song, name)
    await playOwnServer(page, fake, id, name)

    await openConnections()
    await row.getByRole("button", { name: `Remove ${name}` }).click()
    const dialog = page.getByRole("alertdialog")
    const asks = await dialog.innerText()
    check("own-server: Remove asks first and names what goes", asks.includes("This takes 4 songs and 1 tag on them out of your library. Tags and plays come back when the same songs do."), asks)
    await dialog.getByRole("button", { name: "Cancel" }).click()
    check("own-server: Cancel keeps it", (await servers()).length === 1)
    await row.getByRole("button", { name: `Remove ${name}` }).click()
    await dialog.getByRole("button", { name: "Remove" }).click()
    await row.waitFor({ state: "detached" })
    check("own-server: Remove removes it and its songs",
      (await servers()).length === 0 && (await apiCall("GET", `/songs?source=server:${id}&limit=1`)).meta.total === 0)
    check("own-server: and takes them out of the queue", (await readState(page)).songId === null)
  } finally {
    // the other scenarios count the library's songs
    await removeMade()
    await fake.gone()
  }
}

/** Cloud storage over WebDAV: connecting, its folder, its tags, playing, a wrong password and removing it. */
async function cloudStorage({ page }) {
  const fake = await fakeWebdav()
  const servers = async () => (await apiCall("GET", "/servers")).data
  const openConnections = async () => {
    await page.locator(".night-sidebar").getByRole("button", { name: "Settings", exact: true }).click()
    await page.getByRole("navigation", { name: "Groups of settings" }).getByRole("button", { name: "Connections" }).click()
  }
  const removeMade = await keepServers()
  try {
    await openConnections()
    const add = page.locator('[data-setting="storage-add"]')
    await add.getByRole("button", { name: "Connect", exact: true }).click()
    const password = add.getByLabel("Password", { exact: true })
    const address = add.getByLabel("Address of the storage")
    await add.getByText("TorBox", { exact: true }).click()
    const below = async () => (await address.boundingBox()).y > (await password.boundingBox()).y
    check("cloud-storage: TorBox fills in its address, which stands last",
      (await address.inputValue()) === "https://webdav.torbox.app" && (await below()))
    await add.getByText("Nextcloud", { exact: true }).click()
    check("cloud-storage: Nextcloud shows the pattern of an address and fills in none",
      (await address.inputValue()) === "" && (await address.getAttribute("placeholder")).endsWith("/remote.php/dav/files/USERNAME/"))
    await add.getByText("Other (WebDAV)", { exact: true }).click()
    await address.fill(fake.url)
    await add.getByLabel("User name").fill(fake.user)
    await password.fill("wrong")
    await password.press("Enter")
    await add.getByRole("alert").waitFor()
    check("cloud-storage: a wrong password is said", (await add.getByRole("alert").innerText()) === "Wrong user name or password")
    check("cloud-storage: and nothing was kept", (await servers()).length === 0)

    await password.fill("right horse")
    await password.press("Enter")
    const folder = add.getByLabel("Signed in. Which folder holds your music?")
    await folder.waitFor()
    await folder.click()
    await openList(page).waitFor()
    const offered = (await openList(page).getByRole("option").allInnerTexts()).join()
    check("cloud-storage: after signing in, a folder is asked for, all of it first",
      offered === "All folders,Films,Music" && (await folder.innerText()) === "All folders", offered)
    await page.keyboard.press("Escape")
    await openList(page).waitFor({ state: "detached" })
    await choose(page, folder, "Music")
    await add.getByRole("button", { name: "Add", exact: true }).click()
    const row = page.locator('.set-row[data-setting^="server-"]:not([data-setting="server-add"])')
    await row.getByText("2 songs, read").waitFor()
    check("cloud-storage: connected, its files are counted", (await row.innerText()).includes("WebDAV · 2 songs, read just now"))
    const kept = await page.evaluate(() => JSON.stringify({ ...localStorage }))
    check("cloud-storage: the password is not in the window's storage", !kept.includes("right horse"))

    const [{ id, name, base_url }] = await servers()
    check("cloud-storage: the folder is part of its address", base_url === `${fake.url}/Music`, base_url)
    const songs = (await apiCall("GET", `/songs?source=server:${id}&limit=10`)).data
    const [first, second] = [1, 2].map((n) => songs.find((s) => s.title === `Cloud song ${n}`))
    check("cloud-storage: the tags arrive, over the names of the paths",
      first?.artist === "Cloud Artist" && first.album === "Cloud Album" && first.duration === 20 && second?.duration === 45,
      JSON.stringify(songs.map((s) => [s.title, s.artist, s.album, s.duration])))
    check("cloud-storage: and the cover beside the files", !!first.album_art_path && !!second.album_art_path)

    await page.locator(".night-sidebar").getByRole("button", { name: "Recently Added", exact: true }).click()
    const listed = page.locator("tbody tr").filter({ hasText: "Cloud song 1" })
    await listed.waitFor()
    check("cloud-storage: the list names the storage on its songs", (await listed.innerText()).includes(name))

    // or the browser plays what it has kept
    const net = await page.context().newCDPSession(page)
    await net.send("Network.enable")
    await net.send("Network.setCacheDisabled", { cacheDisabled: true })
    const passedBefore = fake.state.passedOn
    await setCrossfade(page, 0)
    await setRepeat(page, "none")
    await playQueue(page, [first, second])
    await sleep(2500)
    const one = await readState(page)
    check("cloud-storage: a song of the storage plays", one.songId === first.id && one.isPlaying && one.seek > 1, JSON.stringify(one))
    await skipAhead(page, 2)
    await page.waitForFunction((id) => window.__auroraTest.player.getState().currentSong?.id === id, second.id, { timeout: 30_000 })
    await sleep(2500)
    const two = await readState(page)
    check("cloud-storage: and the next one after it", two.songId === second.id && two.isPlaying && two.seek > 1, JSON.stringify(two))
    check("cloud-storage: which was passed on to another port, without the login",
      fake.state.passedOn > passedBefore && fake.state.loginLeaked === 0, JSON.stringify(fake.state))
    await skipAhead(page, 2)
    await sleep(1500)
    const sought = await readState(page)
    check("cloud-storage: seeking goes on from there", sought.isPlaying && sought.seek > two.seek + 8, `seek ${sought.seek.toFixed(1)}`)

    fake.changePassword("new horse")
    await openConnections()
    await row.getByRole("button", { name: "Look now" }).click()
    await row.getByRole("button", { name: "Sign in again" }).click()
    await row.getByLabel("Password", { exact: true }).fill("new horse")
    await row.getByLabel("Password", { exact: true }).press("Enter")
    await row.getByRole("button", { name: "Look now" }).waitFor()
    check("cloud-storage: signing in again reads it again", !(await row.innerText()).includes("no longer works"))

    await row.getByRole("button", { name: `Remove ${name}` }).click()
    const dialog = page.getByRole("alertdialog")
    const asks = await dialog.innerText()
    check("cloud-storage: Remove asks first and names what goes", asks.includes("This takes 2 songs out of your library. Tags and plays come back when the same songs do."), asks)
    await dialog.getByRole("button", { name: "Remove" }).click()
    await row.waitFor({ state: "detached" })
    check("cloud-storage: Remove removes it and its songs",
      (await servers()).length === 0 && (await apiCall("GET", `/songs?source=server:${id}&limit=1`)).meta.total === 0)

    // a folder with files and none of them music
    await add.getByRole("button", { name: "Connect", exact: true }).click()
    await address.fill(fake.url)
    await add.getByLabel("User name").fill(fake.user)
    await password.fill("new horse")
    await password.press("Enter")
    await choose(page, folder, "Films")
    await add.getByRole("button", { name: "Add", exact: true }).click()
    await row.getByText("Signed in, but there are no music files yet.").waitFor()
    check("cloud-storage: a storage with no music is not an error", (await row.getByRole("button", { name: "Look now" }).count()) === 1)
  } finally {
    // the other scenarios count the library's songs
    await removeMade()
    await fake.close()
  }
}

/** A longer line under the name pushes none of the buttons beside it out of the page. */
async function headFits(page, name) {
  const was = page.viewportSize()
  for (const width of [1440, 1280, 1000]) {
    await page.setViewportSize({ width, height: 800 })
    await sleep(500)
    const { right, end, cut } = await page.locator("[data-scroll-main] header").evaluate((head) => {
      const line = head.querySelector("p")
      return {
        right: Math.max(...[...head.querySelectorAll("button")].map((b) => b.getBoundingClientRect().right)),
        end: head.getBoundingClientRect().right,
        cut: line.scrollWidth - line.clientWidth,
      }
    })
    check(`${name}: at ${width} the head's buttons are all there and its line is whole`, right <= end && cut <= 1, `buttons to ${right} of ${end}, ${cut} px cut`)
  }
  await page.setViewportSize(was)
}

/** Lines of a list whose songs are not in the library stand in it as gray rows, and take their song when it is there. */
async function waitingRows({ page }) {
  const { data: [song] } = await apiCall("GET", "/songs?limit=1&sort=title")
  const name = `e2e waiting ${Date.now()}`
  const form = new FormData()
  // the addition makes it unsure, whatever length the song has
  const table = ["Title,Artist", `"Nowhere To Be Found","Nobody"`, `"${song.title} (Remastered 2011)","${song.artist}"`].join("\n")
  form.append("file", new Blob([table]), `${name}.csv`)
  const headers = TOKEN ? { "X-Aurora-Token": TOKEN } : {}
  const { data: list } = await (await fetch(`${API}/api/playlists/import`, { method: "POST", body: form, headers })).json()
  try {
    check("waiting-rows: a list of which nothing is surely there is made", list.matched_count === 0 && list.unmatched_paths.length === 2, JSON.stringify(list))
    await page.reload()
    await page.locator(".night-sidebar").getByText(name, { exact: true }).click()
    await page.getByText("Not in your library", { exact: true }).waitFor()
    await headFits(page, "waiting-rows")
    check("waiting-rows: a placeholder that has no room ends in an ellipsis", await page.locator(".view-search input").evaluate((el) => getComputedStyle(el).textOverflow) === "ellipsis")
    await page.getByRole("button", { name: /^Yes, .* is this one$/ }).click()
    const row = page.locator(`[data-scroll-main] tr[data-song-id="${song.id}"]`)
    await row.waitFor()
    const left = (at) => at.evaluate((e) => Math.round(e.getBoundingClientRect().left))
    const [gray, white] = [await left(page.getByText("Nowhere To Be Found", { exact: true })), await left(row.getByText(song.title, { exact: true }))]
    check("waiting-rows: the name of a gray row stands under those of the songs", gray === white, `${gray} and ${white}`)
    const gone = page.getByText("Nowhere To Be Found", { exact: true })
    const remove = async () => {
      await page.getByRole("button", { name: "Remove Nowhere To Be Found from this playlist" }).click()
      await gone.waitFor({ state: "detached" })
    }
    const missing = page.locator("[data-scroll-main] header .count-more")
    await remove()
    const none = await missing.count()
    await page.getByRole("button", { name: "Undo" }).click()
    await gone.waitFor()
    const { data: back } = await apiCall("GET", `/playlists/${list.playlist_id}`)
    const above = (await gone.boundingBox()).y < (await row.boundingBox()).y
    check("waiting-rows: Undo puts a removed row back in its place, and the head counts it",
      none === 0 && (await missing.innerText()).includes("1 missing") && above && back.waiting?.[0]?.position === 0 && back.songs[0].position === 1,
      JSON.stringify({ none, above, waiting: back.waiting, song: back.songs[0]?.position }))
    await remove()
    const { data: now } = await apiCall("GET", `/playlists/${list.playlist_id}`)
    check("waiting-rows: Yes puts the song in its place, and a row can be removed", now.songs.length === 1 && now.songs[0].id === song.id && !now.waiting)
  } finally {
    await apiCall("DELETE", `/playlists/${list.playlist_id}`)
  }
}

/** A ZIP of files as they are, not packed. */
function zipOf(files) {
  const parts = []
  const directory = []
  let at = 0
  for (const [name, text] of files) {
    const [title, bytes] = [Buffer.from(name), Buffer.from(text)]
    const about = Buffer.alloc(26)
    about.writeUInt16LE(20, 0)
    about.writeUInt32LE(crc32(bytes), 10)
    about.writeUInt32LE(bytes.length, 14)
    about.writeUInt32LE(bytes.length, 18)
    about.writeUInt16LE(title.length, 22)
    const place = Buffer.alloc(14)
    place.writeUInt32LE(at, 10)
    parts.push(Buffer.from("PK\x03\x04"), about, title, bytes)
    directory.push(Buffer.from("PK\x01\x02\x14\x00"), about, place, title)
    at += 30 + title.length + bytes.length
  }
  const list = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.write("PK\x05\x06")
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, list, end])
}

/** Playlists of other services: from the plus beside Playlists, by a link and from Spotify's download, and Undo.
 *  What the services show is a stand-in; the download is read by the server itself. */
async function moveIn({ page }) {
  const { data: [song] } = await apiCall("GET", "/songs?limit=1&sort=title")
  const run = Date.now()
  const lists = async () => (await apiCall("GET", "/playlists")).data.filter((l) => l.name.includes(String(run)))
  const mine = await apiCall("POST", "/playlists", { name: `Mine ${run}` })
  const dialog = page.getByRole("dialog")
  const undo = page.getByRole("button", { name: "Undo", exact: true })
  const open = async () => {
    await page.getByRole("button", { name: "New playlist", exact: true }).click()
    await page.getByRole("button", { name: "Bring in from elsewhere" }).click()
    await dialog.getByText("Playlists from elsewhere").waitFor()
  }
  try {
    await page.reload()
    await open()
    let answer = { status: 404, json: { detail: "Spotify shows no playlist at this link." } }
    await page.route("**/api/playlists/look/link", (route) => route.fulfill(answer))
    await dialog.getByRole("button", { name: "Paste a link" }).click()
    const link = dialog.getByRole("textbox", { name: "Link to a playlist" })
    await link.fill("https://open.spotify.com/playlist/abc")
    await link.press("Enter")
    await dialog.getByRole("alert").waitFor()
    check("move-in: a wrong link says why, and stays to be mended", (await link.inputValue()).endsWith("/abc"))
    const row = ({ title, artist }) => ({ title, artist, album: null, duration: null, isrc: null })
    const songs = [row(song), row({ title: "Nowhere To Be Found", artist: "Nobody" })]
    const name = `Linked ${run}`
    answer = { json: { data: { service: "Spotify", lists: [{ name, songs, here: 1, name_taken: false, cut: { first: 100, of: null } }] }, message: "ok" } }
    await link.press("Enter")
    await dialog.getByText("2 songs, 1 in your library").waitFor()
    check("move-in: it says that a service shows only the first songs", await dialog.getByText("Spotify shows only the first 100 songs of a list").isVisible())
    check("move-in: nothing is made before the button", (await lists()).length === 1)
    check("move-in: Enter brings in what was looked at", await dialog.getByRole("button", { name: "Bring in this playlist" }).evaluate((b) => b === document.activeElement))
    await page.keyboard.press("Enter")
    await dialog.waitFor({ state: "hidden" })
    const linked = (await lists()).find((l) => l.name === name)
    const { data: held } = await apiCall("GET", `/playlists/${linked?.id}`)
    check("move-in: a link becomes a playlist with a gray row for what is not there", held.songs[0]?.id === song.id && held.waiting?.length === 1, JSON.stringify(held.waiting))
    await undo.click()
    await page.locator(".night-sidebar").getByText(name, { exact: true }).waitFor({ state: "detached" })
    check("move-in: Undo takes it away and leaves the others", (await lists()).map((l) => l.id).join() === String(mine.data.id))

    const track = ({ title, artist }) => ({ track: { trackName: title, artistName: artist, albumName: "" }, episode: null, localTrack: null })
    const playlists = ["A", "B", "C"].map((letter) => ({ name: `${letter} ${run}`, items: songs.map(track) }))
    const buffer = zipOf([["Spotify Account Data/Playlist1.json", JSON.stringify({ playlists })], ["Spotify Account Data/Userdata.json", "{}"]])
    await open()
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), dialog.getByRole("button", { name: "Choose the file" }).click()])
    await chooser.setFiles({ name: "my_spotify_data.zip", mimeType: "application/zip", buffer })
    await dialog.getByText("3 playlists from Spotify").waitFor()
    await dialog.getByRole("checkbox", { name: `B ${run}` }).uncheck()
    await dialog.getByRole("button", { name: "Bring in 2 playlists" }).click()
    await dialog.waitFor({ state: "hidden" })
    const came = (await lists()).filter((l) => l.id !== mine.data.id)
    check("move-in: of Spotify's download only what is ticked comes in", came.map((l) => l.name[0]).sort().join("") === "AC", JSON.stringify(came.map((l) => l.name)))
    await apiCall("PUT", `/playlists/${came.find((l) => l.name[0] === "C").id}`, { name: `Changed ${run}` })
    await undo.click()
    await page.getByText(`“Changed ${run}” was changed since, so it stays`).waitFor()
    check("move-in: Undo leaves a playlist that was changed since", (await lists()).map((l) => l.name[0]).sort().join("") === "CM")
  } finally {
    await page.unroute("**/api/playlists/look/link")
    for (const { id } of await lists()) await apiCall("DELETE", `/playlists/${id}`)
  }
}

/** With Aurora's own engine a kept song is opened by the shell; one whose copy is gone by then is streamed. The shell and
 *  its engine are a stand-in here. */
async function keptInOwnEngine(page, songs) {
  const app = await page.context().browser().newPage()
  try {
    const streamed = []
    app.on("request", (r) => {
      const song = /\/songs\/(\d+)\/remote-stream/.exec(r.url())
      if (song) streamed.push(Number(song[1]))
    })
    await app.addInitScript(({ port, token }) => {
      if (token) window.__AURORA_TOKEN__ = token
      localStorage.setItem("aurora-welcome-dismissed", "1")
      const callbacks = []
      const listeners = []
      const tell = (payload) => setTimeout(() => listeners.forEach((id) => callbacks[id - 1]({ event: "aurora-audio", id, payload })))
      window.__shell = { loads: [], gone: false }
      const does = {
        sidecar_endpoint: () => port,
        "plugin:event|listen": ({ event, handler }) => {
          if (event === "aurora-audio") listeners.push(handler)
          return handler
        },
        audio_load: ({ voice, songId }) => {
          window.__shell.loads.push(songId)
          tell(window.__shell.gone ? { type: "loaderror", voice, reason: "file", message: "gone" } : { type: "load", voice, duration: 20 })
        },
        audio_play: ({ voice }) => tell({ type: "play", voice }),
      }
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback: (callback) => callbacks.push(callback),
        unregisterCallback: () => {},
        convertFileSrc: (path) => path,
        invoke: async (cmd, args) => does[cmd]?.(args) ?? null,
      }
    }, { port: Number(new URL(API).port), token: TOKEN })
    await app.goto(APP)
    await app.waitForFunction(() => window.__auroraTest !== undefined, null, { timeout: 30_000 })
    await app.locator(".night-sidebar").getByRole("img", { name: "Kept on this computer" }).waitFor()
    await setCrossfade(app, 0)
    await app.evaluate(() => window.__auroraTest.settings.setState({ audioEngine: "native" }))
    const look = async () => ({ ...(await readState(app)), loads: await app.evaluate(() => window.__shell.loads), streamed: [...streamed] })

    await playQueue(app, [songs[0]])
    await sleep(2500)
    const own = await look()
    check("keep-offline: the own engine plays a kept song", own.isPlaying && own.seek > 1 && own.loads.join() === `${songs[0].id}` && !own.streamed.length, JSON.stringify(own))

    await app.evaluate(() => { window.__shell.gone = true })
    await playQueue(app, [songs[1]])
    await sleep(2500)
    const back = await look()
    check("keep-offline: one whose copy is gone is streamed", back.isPlaying && back.seek > 1 && back.loads[1] === songs[1].id && back.streamed.includes(songs[1].id), JSON.stringify(back))
    check("keep-offline: and nothing is said of it", (await app.locator("[data-sonner-toast]").count()) === 0)
  } finally {
    await app.close()
  }
}

/** Songs of cloud storage kept on this computer: from the menu, in the head of the list, in Settings, and playing when the
 *  storage is gone. */
async function keepOffline({ page }) {
  const fake = await fakeWebdav()
  const made = []
  let open = true
  try {
    const { data: server } = await apiCall("POST", "/servers", { kind: "webdav", url: fake.url, username: fake.user, password: "right horse", folder: "Music" })
    await fetch(`${API}/api/servers/${server.id}/sync`, { method: "POST" }).then((r) => r.text())
    const songs = (await apiCall("GET", `/songs?source=server:${server.id}&limit=10&sort=title`)).data
    const name = `e2e kept ${Date.now()}`
    const { data: list } = await apiCall("POST", "/playlists", { name })
    made.push(list.id)
    for (const song of songs) await apiCall("POST", `/playlists/${list.id}/songs`, { song_id: song.id })
    await page.reload()
    const entry = page.locator(".night-sidebar").getByText(name, { exact: true })
    await entry.click()
    const head = page.locator("[data-scroll-main] header")
    await head.getByText(name).waitFor()
    const pick = async (label) => {
      // the menu offers it once the window has asked what can be kept
      const item = page.getByRole("menuitem", { name: label, exact: true })
      for (let i = 0; i < 20; i++) {
        await entry.click({ button: "right" })
        if (await item.count()) return item.click()
        await page.keyboard.press("Escape")
        await sleep(500)
      }
      throw new Error(`the menu does not offer "${label}"`)
    }
    await pick("Keep on this computer")
    await head.getByText("2 of 2 kept").waitFor({ timeout: 20_000 })
    check("keep-offline: the head of the list says how many are kept", true)
    await headFits(page, "keep-offline")
    check("keep-offline: the side bar marks the list", (await page.locator(".night-sidebar").getByRole("img", { name: "Kept on this computer" }).count()) === 1)
    await keptInOwnEngine(page, songs)

    await fake.close()
    open = false
    const net = await page.context().newCDPSession(page)
    await net.send("Network.enable")
    await net.send("Network.setCacheDisabled", { cacheDisabled: true })
    await setCrossfade(page, 0)
    await playQueue(page, songs)
    await sleep(2500)
    const state = await readState(page)
    check("keep-offline: a kept song plays when the storage is gone", state.songId === songs[0].id && state.isPlaying && state.seek > 1, JSON.stringify(state))
    await page.locator('input[type="range"][aria-label="Seek"]').first().evaluate((input) => input.focus())
    await page.keyboard.press("ArrowRight")
    await sleep(1500)
    const sought = await readState(page)
    check("keep-offline: and seeking works in it", sought.isPlaying && sought.seek > state.seek + 4, `seek ${sought.seek.toFixed(1)}`)

    await page.locator(".night-sidebar").getByRole("button", { name: "Settings", exact: true }).click()
    await page.getByRole("navigation", { name: "Groups of settings" }).getByRole("button", { name: "Connections" }).click()
    const row = page.locator('[data-setting="kept"]')
    check("keep-offline: Settings says how much room they take", /\d MB of 10 GB/.test(await row.innerText()), await row.innerText())
    await choose(page, row.getByLabel("Most space for kept songs"), "Up to 25 GB")
    await row.getByText("of 25 GB").waitFor()

    await pick("Stop keeping")
    await page.locator(".night-sidebar").getByRole("img", { name: "Kept on this computer" }).waitFor({ state: "detached" })
    check("keep-offline: Stop keeping lets the list go", (await apiCall("GET", "/kept")).data.lists.length === 0)
  } finally {
    await page.evaluate(() => window.__auroraTest.player.getState().clearQueue())
    await apiCall("PUT", "/kept/limit", { gb: 10 })
    for (const id of made) await apiCall("DELETE", `/playlists/${id}`)
    for (const s of (await apiCall("GET", "/servers")).data) await apiCall("DELETE", `/servers/${s.id}?confirm=true`)
    if (open) await fake.close()
  }
}

/** From one playlist to another the sky stays as it is: the shade behind the side bar does not go while the next list
 *  loads, and the covers stand where they stood, whether the list has a scrollbar or not. */
async function playlistToPlaylist() {
  const { browser, page } = await openApp({ slow: true })
  const made = []
  try {
    await setCrossfade(page, 0)
    await page.setViewportSize({ width: 1000, height: 680 })
    const songs = []
    for (let i = 0; i < 20; i++) songs.push((await apiCall("POST", "/songs", { title: `e2e sky ${i}`, artist: "E2e Sky" })).data)
    for (const [name, list] of [["e2e long sky", songs], ["e2e short sky", songs.slice(0, 2)]]) {
      const { data } = await apiCall("POST", "/playlists", { name })
      made.push(data.id)
      for (const song of list) await apiCall("POST", `/playlists/${data.id}/songs`, { song_id: song.id })
    }
    await page.reload()
    const open = (name) => page.locator(".night-sidebar").getByText(name, { exact: true }).click()
    const title = page.locator("[data-scroll-main] h1")
    await open("e2e long sky")
    await page.locator(".shelf-room").waitFor()
    /** where the front cover is once it has come to rest: the same place in ten frames of the scene. A frame moves it by
     *  0.05 s at most, so a machine that draws two a second needs half a minute. */
    const front = () => page.evaluate(() => new Promise((done, fail) => {
      let last, still = 0, frames = 0
      const late = setTimeout(() => fail(new Error(`the covers do not come to rest: ${frames} frames, the front one at ${last}`)), 90_000)
      const off = window.__auroraTest.stage.onFrame((f) => {
        frames++
        const x = f.shelf.find((s) => s.away < 0.01)?.x
        still = Math.abs(x - last) < 0.02 ? still + 1 : 0
        last = x
        if (still < 10) return
        clearTimeout(late)
        off()
        done(x)
      })
    }))
    const long = await front()
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".night-sidebar"), "::before").opacity === "1")
    await page.route(`**/api/playlists/${made[1]}`, async (route) => {
      await sleep(400)
      await route.continue()
    })
    await page.evaluate(() => {
      const seen = (window.__shade = [])
      const look = () => {
        const { content, opacity } = getComputedStyle(document.querySelector(".night-sidebar"), "::before")
        seen.push(content === "none" ? 0 : Number(opacity))
        window.__looking = requestAnimationFrame(look)
      }
      look()
    })
    await open("e2e short sky")
    await title.getByText("e2e short sky").waitFor()
    const short = await front()
    const least = await page.evaluate(() => (cancelAnimationFrame(window.__looking), Math.min(...window.__shade)))
    check("playlist to playlist: the side bar keeps its shade while the next list loads", least === 1, `down to ${least}`)
    const bars = await page.locator("[data-scroll-main]").evaluate((e) => e.offsetWidth - e.clientWidth)
    check("playlist to playlist: the covers stand where they stood", bars === 0 && Math.abs(long - short) < 1, `${long} and ${short}, scrollbar ${bars}`)
  } finally {
    await browser.close()
    for (const id of made) await apiCall("DELETE", `/playlists/${id}`)
  }
}

/** The covers stand still while a panel comes, the ground stays when Settings opens, and of several quick presses
 *  only the last page is drawn. */
// The clear sky: behind a page without covers with each aurora, and behind lists too when the switch is on. It is no lighter
// than words can stand on, and stays where it is when the page changes.
async function skyAround({ lib }) {
  const { browser, page } = await openApp({ gpu: true })
  const missing = []
  page.on("console", (m) => /cannot draw the aurora/.test(m.text()) && missing.push(m.text()))
  try {
    await setCrossfade(page, 0)
    await page.setViewportSize({ width: 1440, height: 900 })
    const side = page.locator(".night-sidebar")
    const go = async (name) => { await side.getByRole("button", { name, exact: true }).click(); await sleep(1500) }
    await playQueue(page, [lib.get("len_20s.flac"), lib.get("tone_16_44.flac")])
    await go("Settings")
    if (!(await page.locator(".skies canvas").count())) await page.getByText("Look and motion", { exact: true }).first().click()
    const words = "[data-scroll-main] *, .night-sidebar * { visibility: hidden !important }"
    /** the light behind the page, as shares of white: the lightest spot where words stand, and a row of spots in the sky */
    const seen = async () => {
      const style = await page.addStyleTag({ content: words })
      await sleep(200)
      const shot = (await page.screenshot()).toString("base64")
      await style.evaluate((e) => e.remove())
      return page.evaluate(async (png) => {
        const picture = new Image()
        picture.src = `data:image/png;base64,${png}`
        await picture.decode()
        const canvas = new OffscreenCanvas(picture.width, picture.height), draw = canvas.getContext("2d")
        draw.drawImage(picture, 0, 0)
        const light = (x, y, w, h) => {
          const { data } = draw.getImageData(x, y, w, h), all = []
          for (let i = 0; i < data.length; i += 4) {
            const [r, g, b] = [0, 1, 2].map((k) => { const v = data[i + k] / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
            all.push(r * 0.2126 + g * 0.7152 + b * 0.0722)
          }
          return all.sort((a, b) => a - b)
        }
        const list = light(280, 400, 1100, 360)
        const across = (y) => Array.from({ length: 24 }, (_, i) => { const l = light(290 + i * 46, y, 30, 60); return l.reduce((a, b) => a + b, 0) / l.length })
        return { top: list.at(-1), row: across(400), high: across(100) }
      }, shot)
    }
    const ribbons = await seen()
    const choose = async (name) => {
      await page.getByRole("radiogroup", { name: "Aurora", exact: true }).getByText(name, { exact: true }).click()
      await sleep(1500)
      return seen()
    }
    const curtains = await choose("Curtains")
    const silk = await choose("Silk")
    await page.getByRole("switch", { name: "Aurora behind lists", exact: true }).click()
    if (!(await page.evaluate(() => document.documentElement.hasAttribute("data-sky-around")))) return check("sky around: the choice reaches the scene", false)
    await go("All Songs")
    if (!(await page.locator(".shelf-room").count())) return console.log("SKIP sky around: no 3D graphics here")
    const list = await seen()
    await go("Settings")
    const settings = await seen()
    check("sky around: this chip draws every aurora", missing.length === 0, missing.join(" "))
    const lit = Math.max(...ribbons.high), other = [silk, curtains].map((s) => Math.max(...s.high.map((v, i) => Math.abs(v - ribbons.high[i]))))
    check("sky around: Silk and Curtains are other auroras than Ribbons, at once", other.every((v) => v > lit * 0.15), `${other.map((v) => v.toFixed(4)).join(" and ")} of ${lit.toFixed(4)}`)
    // the quiet text's own colour, on the lightest spot
    const contrast = (top) => (0.4566 + 0.05) / (top + 0.05)
    check("sky around: words can be read on its lightest spot", [list, settings, ribbons, silk, curtains].every((s) => contrast(s.top) >= 4.5), Object.entries({ list, settings, ribbons, silk, curtains }).map(([name, s]) => `${name} ${contrast(s.top).toFixed(1)}:1`).join(", "))
    const most = Math.max(...list.row), least = Math.min(...list.row)
    check("sky around: there is light and night in it", most > least * 1.5, `${most.toFixed(4)} and ${least.toFixed(4)}`)
    // a list has it darker than Settings: what counts is where the light is, 1 being the same places
    const even = (row) => { const mean = row.reduce((a, b) => a + b, 0) / row.length, off = row.map((v) => v - mean), size = Math.hypot(...off); return off.map((v) => v / size) }
    const there = even(settings.row), alike = even(list.row).reduce((sum, v, i) => sum + v * there[i], 0)
    check("sky around: it stays where it is from page to page", alike > 0.6, alike.toFixed(2))

    // a scrolled list without covers: under its head and its headings is the sky, and no row
    for (let i = (await apiCall("GET", "/songs?limit=1000")).data.filter((s) => s.title.startsWith("e2e room ")).length; i < 30; i++) {
      await apiCall("POST", "/songs", { title: `e2e room ${i}`, artist: "E2e Room" })
    }
    await page.evaluate(() => localStorage.setItem("aurora-covers-above", "false"))
    await page.reload()
    await go("All Songs")
    await playQueue(page, [lib.get("len_20s.flac"), lib.get("tone_16_44.flac")])
    await page.mouse.move(800, 600)
    await page.mouse.wheel(0, 700)
    await sleep(1500)
    const band = async (hidden) => {
      const style = await page.addStyleTag({ content: `${hidden} { visibility: hidden !important }` })
      await sleep(100)
      const shot = (await page.screenshot({ clip: { x: 270, y: 0, width: 1150, height: await headingsEnd() } })).toString("base64")
      await style.evaluate((e) => e.remove())
      return shot
    }
    const headingsEnd = () => page.evaluate(() => Math.floor(document.querySelector(".song-head").getBoundingClientRect().bottom) - 1)
    const covered = await band(".shelf-head *, .song-head *, .song-head")
    const open = await band("[data-scroll-main] *")
    const { off, ratio, sky } = await page.evaluate(async (shots) => {
      const [a, b] = await Promise.all(shots.map(async (png) => {
        const picture = new Image()
        picture.src = `data:image/png;base64,${png}`
        await picture.decode()
        const draw = new OffscreenCanvas(picture.width, picture.height).getContext("2d")
        draw.drawImage(picture, 0, 0)
        const { data } = draw.getImageData(0, 0, picture.width, picture.height), all = []
        for (let i = 0; i < data.length; i += 4) all.push([data[i], data[i + 1], data[i + 2]])
        return all
      }))
      const lum = (p) => p.map((v) => v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
      const most = (of) => of.reduce((m, v) => Math.max(m, v), 0)
      // a star is no place a word stands on
      const lightest = (of) => of.sort((x, y) => y - x)[Math.floor(of.length / 1000)]
      const words = [...document.querySelectorAll(".shelf-head *, .song-head, .song-head *")].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && e.checkVisibility({ visibilityProperty: true }))
      const quiet = Math.min(...words.map((e) => lum(getComputedStyle(e).color.match(/[\d.]+/g).slice(0, 3).map(Number))))
      return { off: a.filter((p, i) => p.some((v, k) => Math.abs(v - b[i][k]) > 12)).length / a.length, ratio: (quiet + 0.05) / (lightest(a.map(lum)) + 0.05), sky: most(b.map((p) => Math.max(...p))) }
    }, [covered, open])
    check("sky around: the list is scrolled, and there is light over it", sky > 40 && !(await page.locator(".shelf-room").count()) && (await page.locator("[data-scroll-main]").evaluate((e) => e.scrollTop)) > 300, `lightest ${sky}`)
    check("sky around: without covers the sky goes on under the head of a scrolled list", off < 0.002, `${(off * 100).toFixed(2)} % of it is something else`)
    check("sky around: and its words can be read there", ratio >= 4.5, `${ratio.toFixed(1)}:1`)
  } finally {
    await browser.close()
  }
}

async function calmPages({ lib }) {
  const { browser, page } = await openApp({ gpu: true })
  try {
    await setCrossfade(page, 0)
    await page.setViewportSize({ width: 1440, height: 900 })
    for (let i = (await apiCall("GET", "/songs?limit=1000")).data.filter((s) => s.title.startsWith("e2e room ")).length; i < 30; i++) {
      await apiCall("POST", "/songs", { title: `e2e room ${i}`, artist: "E2e Room" })
    }
    await page.reload()
    await page.evaluate(() => window.__auroraTest.player.getState().clearQueue())
    await page.reload()
    const side = page.locator(".night-sidebar")
    const go = (name) => side.getByRole("button", { name, exact: true }).click()
    await go("All Songs")
    const main = page.locator("[data-scroll-main]")
    await main.locator("tbody tr").first().waitFor()
    // the panels' buttons come with a song
    await playQueue(page, [lib.get("len_20s.flac"), lib.get("tone_16_44.flac")])
    await page.getByRole("button", { name: "Pause", exact: true }).click()
    await sleep(1500)
    if (!(await page.locator(".shelf-room").count())) return console.log("SKIP calm pages: no 3D graphics here")
    const lit = await page.evaluate(() => {
      const root = document.documentElement.style
      const lum = (css) => css.match(/\d+/g).slice(0, 3).map((v) => v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
      const set = root.getPropertyValue("--night-lit")
      const go = getComputedStyle(document.querySelector("[data-scroll-main] .btn-go")).backgroundColor
      return { set, go, key: root.getPropertyValue("--night-key"), contrast: set && (lum(set) + 0.05) / (lum("10 11 16") + 0.05) }
    })
    check("calm pages: the Play button has the song's colour, light enough to write on",
      lit.set !== "" && lit.go === lit.set.replaceAll(" ", ", ") && lit.contrast >= 7, `key ${lit.key}, button ${lit.go}, ${lit.contrast?.toFixed?.(1)}:1`)
    const stand = () => page.evaluate(() =>
      [...document.querySelectorAll(".shelf-cover, [data-scroll-main] tbody tr")]
        .filter((e) => !e.hidden)
        .map((e) => { const r = e.getBoundingClientRect(); return `${r.x},${r.y},${r.width}` })
        .join(";"))
    const stood = await stand()
    for (const name of ["Open queue", "Open lyrics"]) {
      await page.getByRole("button", { name }).click()
      await sleep(600)
      check(`calm pages: ${name.toLowerCase()} moves no cover and no row`, (await stand()) === stood)
    }
    await page.keyboard.press("Escape")
    await sleep(400)

    // the size the app opens in
    await page.setViewportSize({ width: 1280, height: 800 })
    await sleep(600)
    await page.getByRole("button", { name: "Open queue" }).click()
    await sleep(600)
    const under = await underPanel(page)
    check("calm pages: at 1280 no button of the head lies under the queue", under.length === 0, under.join(", "))
    check("calm pages: and the title is whole", await main.locator("h1").evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
    if (process.env.AURORA_E2E_SHOTS) await page.screenshot({ path: `${process.env.AURORA_E2E_SHOTS}/head-1280.png` })
    await page.keyboard.press("Escape")
    await sleep(400)
    await page.setViewportSize({ width: 1440, height: 900 })
    await sleep(600)

    await page.evaluate(() => {
      window.__ground = []
      window.__auroraTest.stage.onFrame((f) => window.__ground.push([performance.now(), f.shore.a]))
    })
    const from = await page.evaluate(() => performance.now())
    await go("Settings")
    await sleep(900)
    const least = await page.evaluate((t) => Math.min(...window.__ground.filter(([at]) => at > t).map(([, a]) => a)), from)
    check("calm pages: the ground stays when Settings opens", least > 0.5, least.toFixed(2))

    await go("All Songs")
    await main.locator("tbody tr").first().waitFor()
    await sleep(900)
    await page.evaluate(() => {
      window.__titles = new Set()
      new MutationObserver(() => {
        for (const h of document.querySelectorAll("[data-scroll-main] h1")) window.__titles.add(h.textContent)
      }).observe(document.querySelector("[data-scroll-main]"), { childList: true, subtree: true })
      const press = (n) => [...document.querySelectorAll(".night-sidebar button")].find((b) => b.textContent.trim() === n).click()
      press("History")
      setTimeout(() => press("Albums"), 30)
      setTimeout(() => press("Recently Added"), 60)
    })
    await sleep(1500)
    const titles = await page.evaluate(() => [...window.__titles])
    check("calm pages: three quick presses end on the third page", (await main.locator("h1").textContent()) === "Recently Added", titles.join())
    check("calm pages: without drawing the others", !titles.includes("History") && !titles.includes("Albums"), titles.join())

    // a wall that rose like the other pages would have no height until it had arrived
    const heights = await page.evaluate(() => new Promise((done) => {
      const seen = []
      const from = performance.now()
      const look = () => {
        const wall = document.querySelector(".mix-wall")
        if (wall) seen.push(wall.clientHeight)
        if (performance.now() - from < 900) requestAnimationFrame(look)
        else done(seen)
      }
      ;[...document.querySelectorAll(".night-sidebar button")].find((b) => b.textContent.trim() === "Albums").click()
      look()
    }))
    check("calm pages: a wall of covers stands at its full height from its first frame", heights.length > 0 && Math.min(...heights) > 400, `${Math.min(...heights)}px`)
  } finally {
    await browser.close()
  }
}

/** What the usability pass found: undo for the queue, keys that do what they say, and places that keep what was typed. */
async function usability({ page, lib }) {
  const player = () => page.evaluate(() => {
    const p = window.__auroraTest.player.getState()
    return { queue: p.queue.map((s) => s.id), song: p.currentSong?.id ?? null, isPlaying: p.isPlaying, seek: p.seek }
  })
  const fresh = async () => {
    await page.evaluate(() => localStorage.removeItem("aurora-queue-v1"))
    await page.reload()
    await page.waitForFunction(() => window.__auroraTest !== undefined)
  }
  const [a, b, c, d] = ["len_20s.flac", "len_45s.flac", "len_300s.flac", "tone.mp3"].map((f) => lib.get(f))
  await setCrossfade(page, 0)
  await setRepeat(page, "none")

  // scenarios before this one may leave songs without a file, which cannot be queued
  const total = (await apiCall("GET", "/songs?limit=1000")).data.filter((s) => s.file_path || s.source.startsWith("addon:")).length
  // Shuffle library takes the whole list, of which only the first page of two songs has come
  await page.route(/\/api\/songs\?limit=/, async (route) => {
    if (!route.request().url().includes("offset=0")) return
    const res = await route.fetch()
    const body = await res.json()
    await route.fulfill({ response: res, json: { ...body, data: body.data.slice(0, 2) } })
  })
  await fresh()
  await page.getByRole("button", { name: "Shuffle library" }).click()
  await sleep(1500)
  check("usability: Shuffle library queues the whole library", (await player()).queue.length === total, `${(await player()).queue.length} of ${total}`)
  await page.unroute(/\/api\/songs\?limit=/)
  await fresh()

  // a queue built by hand comes back, and the song that was pressed goes on
  await playQueue(page, [a, b])
  await page.evaluate((song) => window.__auroraTest.player.getState().addToQueue(song), c)
  await playQueue(page, [d])
  await sleep(1200)
  const before = await player()
  await page.getByRole("button", { name: "Undo" }).click()
  await sleep(1200)
  const after = await player()
  check("usability: Undo brings the replaced queue back around the song that plays",
    after.song === d.id && JSON.stringify(after.queue) === JSON.stringify([a.id, d.id, b.id, c.id]), JSON.stringify(after.queue))
  check("usability: and the song plays on", after.isPlaying && after.seek > before.seek, `${before.seek} → ${after.seek}`)

  await page.getByRole("button", { name: "Open queue" }).click()
  await page.getByRole("button", { name: "Clear Queue" }).click()
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Queue cleared" })
  await toast.waitFor()
  await sleep(500)
  const [said, panel] = [await toast.boundingBox(), await page.locator(".side-panel").boundingBox()]
  check("usability: a toast stands beside the open panel", said.x + said.width <= panel.x, `${said.x + said.width} and ${panel.x}`)
  await toast.getByRole("button", { name: "Undo" }).click()
  check("usability: Clear Queue can be undone", (await player()).queue.length === 4, JSON.stringify(await player()))
  await page.getByRole("button", { name: "Close queue panel" }).click()

  // Space presses the button the keyboard stands on
  const albums = page.getByRole("button", { name: "Albums", exact: true })
  await page.getByRole("button", { name: "All Songs", exact: true }).click()
  await page.getByRole("button", { name: "All Songs", exact: true }).focus()
  for (let i = 0; i < 12 && !(await albums.evaluate((el) => el.matches(":focus-visible"))); i++) await page.keyboard.press("Tab")
  await page.keyboard.press("Space")
  await page.getByRole("heading", { name: "Albums" }).waitFor({ timeout: 3000 }).catch(() => {})
  check("usability: Space on a focused button presses it and leaves the music", (await player()).isPlaying && await page.getByRole("heading", { name: "Albums" }).count() === 1)

  await page.getByRole("button", { name: "All Songs", exact: true }).click()
  await page.locator(".view-search input").waitFor()
  await sleep(500)
  await page.keyboard.press("Control+f")
  await sleep(300)
  check("usability: Ctrl+F stays on the page and goes to its search", await page.locator(".view-search input").evaluate((el) => el === document.activeElement))
  await page.locator(".view-search input").blur()

  // an album's page, opened from a song: its songs in track order, and Escape or Alt+Left leave it
  for (const key of ["Escape", "Alt+ArrowLeft"]) {
    await page.getByRole("button", { name: "All Songs", exact: true }).click()
    // only the rows near the view are drawn: the search brings the one that is wanted
    await page.locator(".view-search input").fill("len_20s")
    await page.locator(".song-row", { hasText: "len_20s" }).click({ button: "right" })
    await page.getByRole("menuitem", { name: "Go to album" }).click()
    await page.locator(".album-page .song-row").first().waitFor()
    if (key === "Escape") {
      const titles = await page.locator(".album-page .song-row").allInnerTexts()
      check("usability: an album is listed in track order", titles[0].includes("tone_16_44") && titles[1].includes("tone_24_96"), titles.slice(0, 2).join(" | "))
    }
    await page.keyboard.press(key)
    await page.locator(".album-page").waitFor({ state: "detached", timeout: 3000 }).catch(() => {})
    check(`usability: ${key} leaves the album's page`, await page.locator(".album-page").count() === 0)
  }

  await page.getByRole("button", { name: "Settings", exact: true }).click()
  await page.locator("[data-settings-search]").fill("sleep")
  await page.getByRole("button", { name: "Open queue", exact: true }).first().waitFor()
  check("usability: the settings search finds the sleep timer", await page.getByText("Sleep timer").count() > 0)

  await page.locator("[data-settings-search]").fill("add a folder")
  await page.getByRole("button", { name: "Choose a folder" }).click()
  const dialog = page.getByRole("dialog")
  check("usability: a folder is watched unless that is unticked", await dialog.getByRole("checkbox").last().isChecked())
  await dialog.locator("#scan-path").fill("/no/such/folder")
  await dialog.getByRole("button", { name: "Add", exact: true }).click()
  await dialog.getByText("There is no folder at that place.").waitFor({ timeout: 5000 }).catch(() => {})
  check("usability: a wrong path keeps the dialog and what was typed",
    await dialog.getByText("There is no folder at that place.").count() === 1 && await dialog.locator("#scan-path").inputValue() === "/no/such/folder")
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await fresh()
}

/** The small things of the usability pass that can be seen: the ticked songs, the line in the head, the queue. */
async function usabilityLooks({ page, lib }) {
  const songs = ["len_20s.flac", "len_45s.flac", "len_300s.flac", "tone.mp3"].map((f) => lib.get(f))
  const queue = () => page.evaluate(() => window.__auroraTest.player.getState().queue.map((s) => s.id))
  const size = page.viewportSize()
  await setCrossfade(page, 0)
  await setRepeat(page, "none")

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByRole("button", { name: "All Songs", exact: true }).click()
  await page.getByRole("button", { name: "Select", exact: true }).click()
  for (const i of [0, 1, 2]) await page.locator(".song-row").nth(i).getByRole("checkbox").click()
  check("looks: select mode says how many are ticked", await page.getByText("3 selected").count() === 1)
  await page.getByRole("button", { name: "More for the selection" }).click()
  check("looks: More opens the menu of all of them", await page.getByRole("menu").getByText("3 songs").count() === 1)
  await page.keyboard.press("Escape")

  // the line under a page's name, inside the head
  const list = (await apiCall("POST", "/playlists", { name: "e2e looks" })).data.id
  for (const song of songs) await apiCall("POST", `/playlists/${list}/songs`, { song_id: song.id })
  await page.reload()
  await page.waitForFunction(() => window.__auroraTest !== undefined)
  await page.locator(".night-sidebar").getByText("e2e looks", { exact: true }).click()
  const line = page.locator(".night-main header").getByText(/^4 songs/)
  await line.waitFor({ timeout: 5000 }).catch(() => {})
  const [under, name, head] = await Promise.all(
    [line, page.getByRole("heading", { name: "e2e looks" }), page.locator(".night-main header", { has: page.getByRole("heading", { name: "e2e looks" }) })].map((l) => l.boundingBox()))
  check("looks: at 1280x800 the count stands under the name, inside the head",
    under && under.y >= name.y + name.height - 2 && under.y + under.height <= head.y + head.height, JSON.stringify({ under, name, head }))

  // the queue
  await playQueue(page, songs)
  await page.getByRole("button", { name: "Open queue" }).click()
  const rows = page.locator(".side-panel [data-queue-at]")
  await rows.first().waitFor()
  await sleep(400)
  const ends = () => page.locator(".side-panel .tabular-nums.min-w-10").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().right)))
  const lengths = await ends()
  check("looks: the lengths in the queue end on one line", lengths.length === songs.length && new Set(lengths).size === 1, lengths.join())
  await rows.first().hover()
  check("looks: also when a row is pointed at", JSON.stringify(await ends()) === JSON.stringify(lengths), (await ends()).join())
  const boxes = await rows.first().getByRole("button").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()))
  check("looks: a queue row's buttons are 28 px or more, 4 px apart",
    // the grip, Remove and More
    boxes.length === 3 && boxes.every((b) => b.width >= 28 && b.height >= 28) && boxes[2].x - boxes[1].right >= 4, JSON.stringify(boxes))
  await rows.first().focus()
  await page.keyboard.press("Alt+ArrowDown")
  await sleep(300)
  check("looks: Alt+Down moves the focused row", JSON.stringify(await queue()) === JSON.stringify([0, 2, 1, 3].map((i) => songs[i].id)), JSON.stringify(await queue()))
  await page.keyboard.press("Alt+ArrowUp")
  await sleep(300)
  check("looks: and the focus goes with it", JSON.stringify(await queue()) === JSON.stringify(songs.map((s) => s.id)), JSON.stringify(await queue()))

  await page.mouse.move(0, 0)
  await page.evaluate(() => window.__auroraTest.player.setState((s) => ({ queueHistory: s.queue.slice(0, 2) })))
  await page.locator(".side-panel").getByRole("button", { name: /^History/ }).click()
  await sleep(400)
  const all = await ends()
  check("looks: the lengths in History end on the same line", all.length === songs.length + 2 && new Set(all).size === 1, all.join())
  await page.locator(".side-panel").getByRole("button", { name: /^History/ }).click()
  await page.evaluate(() => window.__auroraTest.player.setState({ queueHistory: [] }))

  const timer = page.getByRole("button", { name: /^Sleep timer/ })
  check("looks: the sleep timer is one line", (await timer.innerText()).includes("Off") && await page.getByRole("button", { name: "15 min" }).count() === 0)
  await timer.click()
  await page.getByRole("button", { name: "15 min" }).click()
  check("looks: the line says what was chosen", (await timer.innerText()).includes("15 min"), await timer.innerText())
  await page.getByRole("button", { name: "Clear Queue" }).click()
  check("looks: Clear Queue stands in the head and clears", (await queue()).length === 1)

  await page.evaluate(() => window.__auroraTest.player.getState().clearSleepTimer())
  await page.evaluate(() => localStorage.removeItem("aurora-queue-v1"))
  await apiCall("DELETE", `/playlists/${list}`)
  if (size) await page.setViewportSize(size)
}

/** An assistant, through the bridge process, plays, pauses and queues in the real page. Needs the server binary. */
async function assistants({ page, lib }) {
  await page.reload()
  await page.waitForFunction(() => window.__auroraTest !== undefined)
  await page.locator(".night-sidebar").getByRole("button", { name: "Settings", exact: true }).click()
  await page.getByRole("navigation", { name: "Groups of settings" }).getByRole("button", { name: "Connections" }).click()
  const row = page.locator('[data-setting="assistant"]')
  const enable = row.getByRole("switch")
  check("assistants: off until asked", (await enable.getAttribute("aria-checked")) === "false")
  await enable.click()
  const pasted = JSON.parse(await row.locator("pre").innerText({ timeout: 10_000 }))
  check("assistants: the configuration names the server and “mcp”", pasted.mcpServers.aurora.args[0] === "mcp")

  const db = (await apiCall("GET", "/health")).db_path
  const bridge = startBridge(process.env.AURORA_E2E_SERVER ?? pasted.mcpServers.aurora.command, db)
  const player = () => page.evaluate(() => {
    const s = window.__auroraTest.player.getState()
    return { song: s.currentSong?.id, playing: s.isPlaying, queue: s.queue.map((q) => q.id), volume: s.volume }
  })
  try {
    await bridge.ask("initialize", { protocolVersion: "2025-11-25", capabilities: {} })
    const [a, b, c] = ["len_45s.flac", "len_300s.flac", "len_20s.flac"].map((file) => lib.get(file).id)
    const played = await bridge.call("play", { song_ids: [a, b] })
    let now = await player()
    check("assistants: it plays", played.started && now.playing && now.song === a, JSON.stringify([played, now]))
    await bridge.call("control", { action: "pause", volume: 40 })
    now = await player()
    check("assistants: it pauses", !now.playing && now.volume === 0.4, JSON.stringify(now))
    await bridge.call("queue_songs", { song_ids: [c], where: "end" })
    check("assistants: it queues", (await player()).queue.join() === [a, b, c].join())
    const heard = await bridge.call("now_playing")
    check("assistants: it hears what is playing",
      heard.song?.id === a && !heard.playing && heard.queue.total === 3, JSON.stringify(heard))
    check("assistants: and no file path", !JSON.stringify(heard).includes(AUDIO_DIR))

    const made = await bridge.call("make_playlist", { name: "e2e assistant", song_ids: [b, a] })
    const lists = async () => (await apiCall("GET", "/playlists")).data.map((p) => p.name)
    // a queue it took the place of has an Undo too
    await page.locator("[data-sonner-toast]", { hasText: "e2e assistant" }).getByRole("button", { name: "Undo" }).click({ timeout: 10_000 })
    await sleep(800)
    check("assistants: a playlist it makes can be undone", made.added === 2 && !(await lists()).includes("e2e assistant"))

    await enable.click()
    await sleep(500)
    check("assistants: switched off, the door is shut",
      (await bridge.call("now_playing")).error === "Aurora is not open")
  } finally {
    bridge.stop()
    await page.evaluate(() => localStorage.removeItem("aurora-assistant"))
  }
}

/** Dialogs start from what they were opened on, not from what stood in them last; a wish from a menu is used up. */
async function dialogs({ page, lib }) {
  const run = Date.now()
  const [first, second] = [lib.get("len_45s.flac"), lib.get("len_20s.flac")]
  const playlist = `Dialog list ${run}`
  const { data: list } = await apiCall("POST", "/playlists", { name: playlist })
  await apiCall("POST", `/playlists/${list.id}/songs`, { song_id: first.id })
  const smart = [`Dialog smart A ${run}`, `Dialog smart B ${run}`]
  for (const name of smart) await apiCall("POST", "/smart-playlists", { name, query: 'genre:"E2eRock"' })
  await genreLibrary()
  await apiCall("POST", "/watch", { path: AUDIO_DIR })
  await page.reload()
  const side = page.locator(".night-sidebar")
  const main = page.locator("[data-scroll-main]")
  const dialog = page.getByRole("dialog")
  const go = (name) => side.getByRole("button", { name, exact: true }).click()
  const pick = async (on, item) => {
    await on.click({ button: "right" })
    await page.getByRole("menuitem", { name: item, exact: true }).click()
    await dialog.waitFor()
  }
  const close = async () => {
    await page.keyboard.press("Escape")
    await dialog.waitFor({ state: "hidden" })
  }

  await go("All Songs")
  await page.getByPlaceholder(/^Search titles/).fill("Tone ") // other scenarios leave songs behind, and only the rows in sight are drawn
  for (const song of [first, second]) {
    await pick(main.locator("tbody tr").filter({ hasText: song.title }).getByText(song.title, { exact: true }), "Edit details")
    const title = await page.locator("#edit-title").inputValue()
    check("dialogs: a song's editor holds that song", title === song.title, title)
    await page.locator("#edit-title").fill("typed and left")
    await page.mouse.click(4, 4)
    await sleep(400)
    check("dialogs: a click beside the editor keeps what was typed", (await page.locator("#edit-title").inputValue()) === "typed and left")
    await close()
  }

  for (const name of smart) {
    await pick(side.getByText(name, { exact: true }), "Rename")
    const shown = await page.locator("#mix-name").inputValue()
    check("dialogs: renaming a smart playlist starts from its name", shown === name, shown)
    await page.locator("#mix-name").fill("typed and left")
    await close()
  }

  await go("Mix")
  await page.locator('[data-filter="genre"]').click()
  await page.locator(".mix-panel li").filter({ hasText: "E2eRock" }).locator(".mix-value").click()
  await page.keyboard.press("Escape")
  const saveMix = () => page.getByRole("button", { name: "Save mix" }).click()
  await saveMix()
  await page.locator("#mix-name").fill(`Dialog saved ${run}`)
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await dialog.waitFor({ state: "hidden" })
  await saveMix()
  const again = await page.locator("#mix-name").inputValue()
  check("dialogs: saving a mix a second time starts with no name", again === "", again)
  await close()
  await page.locator(".mix-clear").click()

  await go("All Songs")
  await pick(side.getByText(playlist, { exact: true }), "Edit details")
  const named = await dialog.getByLabel("Name").inputValue()
  check("dialogs: a playlist's menu opens its editor", named === playlist, named)
  await close()
  await go("All Songs")
  await side.getByText(playlist, { exact: true }).click()
  await page.getByRole("button", { name: "Edit playlist" }).waitFor()
  await sleep(500)
  check("dialogs: and does not open it again on the next visit", (await dialog.count()) === 0)

  await go("Settings")
  await page.getByRole("button", { name: "Remove audio" }).waitFor()
  const chooser = page.waitForEvent("filechooser", { timeout: 5000 }).then(() => true, () => false)
  await page.getByText("From another player or service: an M3U, M3U8, CSV or JSON file.").click()
  check("dialogs: a press on the row for bringing in a playlist asks for a file", await chooser)
}

/** The Artist column is off to begin with: ticked, from the next reload on. */
const tickArtist = (page) => page.evaluate(() => localStorage.setItem("aurora-cols-all-songs", JSON.stringify({ order: [], hidden: [], widths: {} })))

/** Sorting never takes the rows off the page: every frame is watched, with an answer that comes late, and with none. */
async function sortRows({ page }) {
  for (let i = (await apiCall("GET", "/songs?limit=1000")).data.filter((s) => s.title.startsWith("e2e room ")).length; i < 30; i++) {
    await apiCall("POST", "/songs", { title: `e2e room ${i}`, artist: "E2e Room" })
  }
  await page.setViewportSize({ width: 1280, height: 700 })
  await tickArtist(page)
  await page.reload()
  await page.locator(".night-sidebar").getByRole("button", { name: "All Songs", exact: true }).click()
  const main = page.locator("[data-scroll-main]")
  await main.locator("tbody tr").first().waitFor()
  await sleep(700)
  let fail = false
  await page.route("**/api/songs?*", async (route) => {
    await sleep(600)
    if (fail) return route.fulfill({ status: 500, json: { message: "no" } })
    await route.fallback()
  })
  const watch = () => page.evaluate(() => {
    const seen = (window.__sortSeen = { least: Infinity, frames: 0, dimmed: false, arrowFirst: false, order: "" })
    const rows = () => [...document.querySelectorAll("[data-scroll-main] tbody tr:not([aria-hidden])")]
    const state = () => [rows()[0]?.textContent, document.querySelector("th[aria-sort]")?.textContent + document.querySelector("th[aria-sort]")?.ariaSort]
    const [first, arrow] = state()
    const look = () => {
      const [now, mark] = state()
      seen.least = Math.min(seen.least, rows().length)
      seen.frames++
      seen.dimmed ||= Number(getComputedStyle(document.querySelector("[data-scroll-main] tbody") ?? document.body).opacity) < 0.9
      // the arrow and the rows change in the same frame
      seen.arrowFirst ||= mark !== arrow && now === first
      if (window.__sortSeen === seen) requestAnimationFrame(look)
    }
    look()
  })
  const seen = () => page.evaluate(() => window.__sortSeen)
  const sorted = () => page.evaluate(() => [...document.querySelectorAll("th[aria-sort]")].map((th) => `${th.textContent} ${th.getAttribute("aria-sort")}`).join())
  const head = (name) => main.locator("thead").getByRole("button", { name })

  await main.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await sleep(300)
  await watch()
  await head("Artist").click()
  await sleep(1500)
  const after = await seen()
  check("sort rows: the rows never leave the page", after.least > 0 && after.frames > 20, `least ${after.least} of ${after.frames} frames`)
  check("sort rows: a slow answer dims them", after.dimmed)
  check("sort rows: the arrow comes with the new order", !after.arrowFirst && (await sorted()) === "Artist ascending", await sorted())
  const gap = await page.evaluate(() => document.querySelector("[data-scroll-main] tbody tr:not([aria-hidden])").getBoundingClientRect().top
    - document.querySelector("thead th").getBoundingClientRect().bottom)
  check("sort rows: a list scrolled past its top begins at the top", Math.abs(gap) < 4, `${Math.round(gap)} px`)

  await head("Title").focus()
  await page.keyboard.press("Enter")
  await page.keyboard.press("Enter")
  await sleep(1500)
  check("sort rows: two quick presses end in the second", (await sorted()) === "Title descending", await sorted())

  fail = true
  await watch()
  await head("Album").click()
  await sleep(1500)
  check("sort rows: an error leaves the rows and the arrow", (await seen()).least > 0 && (await sorted()) === "Title descending", await sorted())
  await page.unroute("**/api/songs?*")
  await page.evaluate(() => localStorage.removeItem("aurora-cols-all-songs"))
}

/** Buttons and the seek bar are never white or silver: a grey cover, a coloured one, none, and nothing on. */
async function controlColours({ lib }) {
  const dir = mkdtempSync(join(tmpdir(), "aurora-covers-"))
  const covers = { grey: "gradients=c0=0x202020:c1=0xe0e0e0:s=300x300", red: "color=c=0xd21e1e:s=300x300" }
  for (const [name, source] of Object.entries(covers)) {
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", source, "-frames:v", "1", join(dir, `${name}.png`)])
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=30", "-i", join(dir, `${name}.png`),
      "-map", "0", "-map", "1", "-c:v", "copy", "-disposition:v", "attached_pic", "-sample_fmt", "s16",
      "-metadata", `title=${name} cover`, "-metadata", `album=${name} cover`, join(dir, `cover_${name}.flac`)])
  }
  await apiCall("POST", "/scan", { folder_path: dir })
  const all = await songsByFile()
  const songs = [all.get("cover_grey.flac"), all.get("cover_red.flac"), lib.get("len_20s.flac")]
  const { browser, page } = await openApp({ gpu: true })
  try {
    await setCrossfade(page, 0)
    await playQueue(page, songs)
    await sleep(800)
    if (!(await page.locator(".night-gl:not([data-flat])").count())) return console.log("SKIP control colours: no 3D graphics here")
    /** --night-lit, and the colour of the seek bar's line */
    const look = async () => {
      await page.getByRole("slider", { name: "Seek" }).fill("10")
      await sleep(1500)
      return page.evaluate(() => {
        const canvas = document.querySelector(".night-seek-bar canvas")
        const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width / 5, canvas.height)
        const sum = [0, 0, 0, 0]
        for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 230) [data[i], data[i + 1], data[i + 2], 1].forEach((v, c) => (sum[c] += v))
        return { lit: document.documentElement.style.getPropertyValue("--night-lit").match(/\d+/g)?.map(Number) ?? [],
          line: sum.slice(0, 3).map((v) => Math.round(v / (sum[3] || 1))) }
      })
    }
    const spread = (c) => Math.max(...c) - Math.min(...c)
    const blue = ([r, g, b]) => b > r + 40 && b > g + 30
    const red = ([r, g, b]) => r > g + 40 && r > b + 30
    const step = async (name, ok) => {
      const got = await look()
      check(`control colours: ${name}`, ok(got.lit) && ok(got.line) && spread(got.line) > 40, `button ${got.lit}, seek bar ${got.line}`)
    }
    // the round Play button of the player is the song's colour too, not white
    const round = () => page.evaluate(() => {
      const button = document.querySelector(".night-pp")
      return { is: getComputedStyle(button).backgroundColor, lit: document.documentElement.style.getPropertyValue("--night-lit") }
    })
    await page.mouse.move(0, 0)
    const pp = await round()
    check("control colours: the player's Play button has it", pp.is.replaceAll(",", "") === pp.lit, `${pp.is}, ${pp.lit}`)
    await step("a grey cover gives Aurora's blue-violet", blue)
    await page.evaluate(() => window.__auroraTest.player.getState().next())
    await step("a coloured cover its own", red)
    await page.evaluate(() => window.__auroraTest.player.getState().next())
    await step("no cover, blue-violet again", blue)
    await page.evaluate(() => window.__auroraTest.player.getState().clearQueue())
    await sleep(1000)
    const idle = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--night-lit").match(/\d+/g)?.map(Number) ?? [])
    check("control colours: and with nothing on", blue(idle), `${idle}`)
  } finally {
    await browser.close()
    for (const song of songs.slice(0, 2)) await apiCall("DELETE", `/songs/${song.id}`)
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The desktop app's window opens before its server answers: here a stand-in shell says "no port yet" for 3 s. */
async function startWindow({ page }) {
  const late = await page.context().browser().newPage()
  const asked = []
  let born = 0
  late.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/")) asked.push({ after: Date.now() - born, url: r.url() })
  })
  await late.addInitScript(({ port, token }) => {
    const at = Date.now()
    if (token) window.__AURORA_TOKEN__ = token
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => 1,
      unregisterCallback: () => {},
      convertFileSrc: (path) => path,
      invoke: async (cmd) => (cmd !== "sidecar_endpoint" ? null : Date.now() - at < 3000 ? 0 : port),
    }
    // the samples drawn for the graphics card (lib/warmUp.ts), and whether they still look like what they stand for
    window.samples = []
    new MutationObserver((list) => {
      for (const place of list.flatMap((l) => [...l.addedNodes]).filter((n) => n.className === "warm-up")) {
        const what = place.firstElementChild
        const look = getComputedStyle(what)
        window.samples.push({
          what: what.classList[0] ?? what.localName,
          boot: !!document.querySelector("#boot"),
          real: what.localName === "canvas" || (look.visibility === "visible" && look.boxShadow !== "none" && look.backgroundImage !== "none"),
          away: place.inert && Number(getComputedStyle(place).opacity) <= 0.01 && document.querySelectorAll(".warm-up").length === 1,
        })
      }
    }).observe(document, { childList: true, subtree: true })
  }, { port: Number(new URL(API).port), token: TOKEN })
  born = Date.now()
  await late.goto(APP)
  await sleep(2400 - (Date.now() - born))
  const waiting = await late.evaluate(() => ({
    line: Number(getComputedStyle(document.querySelector("#boot p")).opacity),
    said: document.querySelector("#boot").textContent,
    other: document.querySelectorAll("[data-sonner-toast], .first-start, tr[data-at]").length,
  }))
  check("start: the sky says it is opening the library", waiting.line > 0.5 && waiting.said === "Opening your library…", JSON.stringify(waiting))
  check("start: no toast, no empty library while it waits", waiting.other === 0, JSON.stringify(waiting))
  check("start: nothing is asked before the server answers", asked.length === 0, JSON.stringify(asked.slice(0, 3)))
  await late.locator("#boot").waitFor({ state: "detached" })
  await late.locator(".night-sidebar").getByRole("button", { name: "All Songs", exact: true }).click()
  await late.locator("tr[data-at]").first().waitFor()
  await late.waitForFunction(() => window.samples.length === 4 && !document.querySelector(".warm-up"), null, { timeout: 8000 }).catch(() => {})
  const samples = await late.evaluate(() => ({ all: window.samples, left: document.querySelectorAll(".warm-up").length }))
  check("start: a menu, a dialog, a panel and the wave are drawn once, unseen, and go again",
    samples.all.map((s) => s.what).join() === "menu,dialog,side-panel,canvas" && samples.all.every((s) => s.real && s.away && !s.boot) && samples.left === 0,
    JSON.stringify(samples))
  check("start: then only the named port is asked", asked.length > 0 && asked.every((a) => a.url.startsWith(`${API}/`)), JSON.stringify(asked.slice(0, 3)))
  await late.close()
}

/** Songs copied into a watched folder are in the list without a click, and a new folder's playlist in the side bar; an
 *  album deleted there goes, the song beside it stays. (Without any music left the folder could be another drive's: then nothing goes.) */
async function watchedFolder({ page }) {
  const music = mkdtempSync(join(tmpdir(), "aurora-watched-"))
  const row = page.locator("tr[data-at]").filter({ hasText: "wandering-tone" })
  const beside = page.locator("tr[data-at]").filter({ hasText: "wandering-beside" })
  // the window asks every five seconds, and at once when it is seen again
  const comes = async (state) => {
    for (let i = 0; i < 24; i++) {
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      if (await row.waitFor({ state, timeout: 500 }).then(() => true, () => false)) return true
    }
    return false
  }
  const playlists = async () => (await apiCall("GET", "/playlists")).data.map((p) => p.id)
  const before = await playlists()
  const { data } = await apiCall("POST", "/watch", { path: music, folder_playlists: true })
  try {
    await page.locator(".night-sidebar").getByRole("button", { name: "All Songs", exact: true }).click()
    await page.getByPlaceholder(/^Search titles/).fill("wandering")
    await sleep(600)
    mkdirSync(join(music, "wandering-album"))
    // a file without tags is called by its name
    writeFileSync(join(music, "wandering-album", "wandering-tone.wav"), wav(7))
    writeFileSync(join(music, "wandering-beside.wav"), wav(8))
    check("watched folder: a new song shows up by itself", await comes("visible"))
    const list = page.locator(".night-sidebar").getByText("wandering-album", { exact: true })
    check("watched folder: the playlist of a new folder shows up by itself",
      await list.waitFor({ timeout: 5000 }).then(() => true, () => false))
    rmSync(join(music, "wandering-album"), { recursive: true })
    check("watched folder: the songs of a deleted album go", await comes("hidden"))
    check("watched folder: the song beside it stays", (await beside.count()) === 1)
  } finally {
    await apiCall("DELETE", `/watch/${data.id}`)
    const left = await apiCall("GET", "/songs?search=wandering&limit=10")
    for (const song of left.data) await apiCall("DELETE", `/songs/${song.id}`)
    for (const id of await playlists()) if (!before.includes(id)) await apiCall("DELETE", `/playlists/${id}`)
    rmSync(music, { recursive: true, force: true })
  }
}

/** One second of quiet; `seed` makes it a recording of its own. */
function wav(seed) {
  const samples = Buffer.alloc(88_200)
  for (let i = 0; i < 44_100; i++) samples.writeInt16LE(Math.round(900 * Math.sin((i * (300 + seed)) / 7000)), i * 2)
  const head = Buffer.alloc(44)
  head.write("RIFF", 0); head.writeUInt32LE(36 + samples.length, 4); head.write("WAVEfmt ", 8)
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22)
  head.writeUInt32LE(44_100, 24); head.writeUInt32LE(88_200, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34)
  head.write("data", 36); head.writeUInt32LE(samples.length, 40)
  return Buffer.concat([head, samples])
}

/** The line between two columns goes where the pointer goes, in All Songs and in a playlist; arrows move it too. */
async function columnWidths({ page, lib }) {
  const before = page.viewportSize()
  await page.setViewportSize({ width: 1440, height: 800 })
  await setCrossfade(page, 0)
  const song = lib.get("len_300s.flac")
  const name = `e2e widths ${Date.now()}`
  const { data: list } = await apiCall("POST", "/playlists", { name })
  await apiCall("POST", `/playlists/${list.id}/songs`, { song_id: song.id })
  const main = page.locator("[data-scroll-main]")
  const side = page.locator(".night-sidebar")
  const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  /** every heading: its width, its left edge, and whether it is sorted by */
  const heads = () => main.locator("thead").evaluate((head) => Object.fromEntries([...head.querySelectorAll("th")].map((th) => {
    const box = th.getBoundingClientRect()
    return [th.textContent.trim(), { width: box.width, left: box.left, sort: th.getAttribute("aria-sort") }]
  })))
  /** the columns right of a line: they stay where they are */
  const after = (all, label) => JSON.stringify(Object.entries(all).filter(([, v]) => v.left > all[label].left + 1)
    .map(([k, v]) => [k, Math.round(v.left), Math.round(v.width)]))
  const sorts = (all) => JSON.stringify(Object.entries(all).map(([k, v]) => [k, v.sort]))
  const grip = (label) => main.getByRole("separator", { name: `Width of ${label}`, exact: true })
  const hold = async (label) => {
    await main.locator("thead th").filter({ hasText: label }).hover()
    const box = await grip(label).boundingBox()
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    return at
  }
  /** moves the held pointer from `at` by `from` to `to` px, and says how far the line was from it at worst */
  const move = async (label, at, from, to) => {
    let worst = 0
    for (let i = 1; i <= 6; i++) {
      const x = at.x + from + ((to - from) * i) / 6
      await page.mouse.move(x, at.y)
      await frames()
      worst = Math.max(worst, Math.abs((await heads())[label].left - x))
    }
    return worst
  }
  const pullBy = async (where, label, by) => {
    const was = await heads()
    await page.evaluate(() => {
      window.__writes = 0
      const set = (window.__setItem ??= Storage.prototype.setItem)
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("aurora-cols-")) window.__writes++
        return set.call(this, key, value)
      }
    })
    const at = await hold(label)
    const worst = await move(label, at, 0, by)
    await page.mouse.up()
    await frames()
    const now = await heads()
    const writes = await page.evaluate(() => window.__writes)
    const tag = `column widths, ${where}, ${label} by ${by}`
    check(`${tag}: the line stays under the pointer`, worst <= 1, `at worst ${worst.toFixed(2)} px`)
    check(`${tag}: its width follows`, Math.abs(now[label].width - (was[label].width - by)) <= 1, `${was[label].width} → ${now[label].width}`)
    // Duration stands left of the line in both lists; at its smallest, the next ones give
    const left = Math.max(96, was.Duration.width + by)
    check(`${tag}: the column left of it gives or takes the room`, Math.abs(now.Duration.width - left) <= 1, `${was.Duration.width} → ${now.Duration.width}`)
    check(`${tag}: nothing right of it moves, and nothing is sorted`, after(now, label) === after(was, label) && sorts(now) === sorts(was), after(now, label))
    check(`${tag}: written once`, writes === 1, `${writes} writes`)
  }
  const open = {
    "All Songs": () => side.getByRole("button", { name: "All Songs", exact: true }).click(),
    "a playlist": async () => {
      await side.getByText(name, { exact: true }).click()
      // the library's table has a Tags line too, and may still be up
      await grip("Artist").waitFor({ state: "detached" })
    },
  }

  try {
    await tickArtist(page)
    await page.reload()
    await page.waitForFunction(() => window.__auroraTest !== undefined)
    for (const [where, label] of [["All Songs", "Artist"], ["a playlist", "Tags"]]) {
      await open[where]()
      await grip(label).waitFor({ state: "attached" })
      for (const by of [60, -60, -40]) await pullBy(where, label, by)
      const kept = (await heads())[label].width
      await page.reload()
      await page.waitForFunction(() => window.__auroraTest !== undefined)
      await open[where]()
      await grip(label).waitFor({ state: "attached" })
      const again = (await heads())[label].width
      check(`column widths, ${where}: the width is still there after a reload`, Math.abs(again - kept) <= 1, `${kept} → ${again}`)
    }

    await open["All Songs"]()
    await grip("Artist").waitFor({ state: "attached" })
    const start = (await heads()).Artist.width
    const startLeft = (await heads()).Duration.width
    let at = await hold("Artist")
    await move("Artist", at, 0, 500)
    const least = (await heads()).Artist.width
    check("column widths: the line stops at the smallest width", Math.abs(least - 100) <= 1, `${least} px`)
    await move("Artist", at, 500, 20)
    const off = Math.abs((await heads()).Artist.left - (at.x + 20))
    check("column widths: and comes back under the pointer", off <= 1, `${off.toFixed(2)} px`)
    await page.keyboard.press("Escape")
    await frames()
    await page.mouse.up()
    check("column widths: Escape puts the old width back", Math.abs((await heads()).Artist.width - start) <= 1, `${(await heads()).Artist.width} px, was ${start}`)
    check("column widths: also that of the column left of the line", Math.abs((await heads()).Duration.width - startLeft) <= 1, `${(await heads()).Duration.width} px, was ${startLeft}`)

    await grip("Artist").dblclick()
    await frames()
    check("column widths: a double click gives the usual width", Math.abs((await heads()).Artist.width - 160) <= 1, `${(await heads()).Artist.width} px`)

    await playQueue(page, [song])
    await sleep(800)
    await page.getByRole("button", { name: "Pause", exact: true }).first().click()
    await sleep(300)
    const seek = (await readState(page)).seek
    await grip("Artist").focus()
    await page.keyboard.press("ArrowLeft")
    await frames()
    const wider = (await heads()).Artist.width
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("ArrowRight")
    await frames()
    const narrower = (await heads()).Artist.width
    check("column widths: the arrows move the line", Math.abs(wider - 176) <= 1 && Math.abs(narrower - 144) <= 1, `${wider}, then ${narrower}`)
    check("column widths: and do not seek", Math.abs((await readState(page)).seek - seek) < 0.5, `${seek} → ${(await readState(page)).seek}`)
    check("column widths: the separator says its width", (await grip("Artist").getAttribute("aria-valuenow")) === "144")

    await page.setViewportSize({ width: 600, height: 800 })
    await sleep(500)
    check("column widths: no grips on a narrow window", (await main.getByRole("separator").count()) === 0)
  } finally {
    await page.evaluate(() => {
      window.__auroraTest.player.getState().clearQueue()
      for (const key of ["aurora-cols-all-songs", "aurora-cols-playlist"]) localStorage.removeItem(key)
    })
    await apiCall("DELETE", `/playlists/${list.id}`)
    await page.setViewportSize(before)
  }
}

/** The app's dropdown by keyboard and pointer: over a list of songs, and in a popover. */
async function dropdowns({ page }) {
  const before = page.viewportSize()
  const list = openList(page)
  const gone = () => list.waitFor({ state: "detached" })
  const focused = () => page.evaluate(() => document.activeElement?.textContent)
  const focusOn = (text) => page.waitForFunction((t) => document.activeElement?.role === "option" && document.activeElement.textContent === t, text, { timeout: 5000 })
    .then(() => true, () => false)
  const inWindow = async (name) => {
    await list.waitFor()
    await sleep(200)
    const { width, height } = page.viewportSize()
    const box = await list.boundingBox()
    const top = await list.evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    })
    check(`dropdowns: the list ${name} lies within the window, over everything`,
      top && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, JSON.stringify(box))
  }
  try {
    await page.setViewportSize({ width: 1000, height: 640 })
    await page.reload()
    await page.locator(".night-sidebar").getByRole("button", { name: "All Songs", exact: true }).click()
    const main = page.locator("[data-scroll-main]")
    await main.locator("tbody tr").first().waitFor()
    const dialog = page.getByRole("dialog")
    const sort = main.getByRole("combobox", { name: /^Sort: / })
    await choose(page, sort, "Title A–Z")
    await sort.focus()
    await page.keyboard.press("Enter")
    check("dropdowns: Enter opens the list at the chosen option", await focusOn("Title A–Z"), await focused())
    await page.keyboard.press("ArrowDown")
    await focusOn("Title Z–A")
    await page.keyboard.press("ArrowDown")
    await focusOn("Artist A–Z")
    await page.keyboard.press("Enter")
    await gone()
    // its word changes with the rows, a moment after the list has closed
    const chosen = await sort.filter({ hasText: "Artist A–Z" }).waitFor({ timeout: 5000 }).then(() => true, () => false)
    check("dropdowns: the arrows and Enter choose", chosen, await sort.innerText())
    check("dropdowns: the focus is back on the control", await sort.evaluate((el) => el === document.activeElement))

    await page.keyboard.press("ArrowDown")
    await focusOn("Artist A–Z")
    await page.keyboard.press("o")
    check("dropdowns: a letter jumps to what begins with it", await focusOn("Oldest first"), await focused())
    await page.keyboard.press("Escape")
    await gone()
    await sleep(300)
    check("dropdowns: Escape closes the list, and chooses nothing", (await sort.innerText()) === "Artist A–Z")

    await sort.click()
    await list.waitFor()
    await page.mouse.click(4, 4)
    await gone()
    check("dropdowns: so does a press beside it", (await sort.innerText()) === "Artist A–Z")

    await main.getByRole("combobox", { name: /^Sort: / }).click()
    await inWindow("of Sort")
    await list.getByRole("option", { name: "Title Z–A", exact: true }).click()
    await gone()
    await page.locator('th[aria-sort="descending"]').filter({ hasText: "Title" }).waitFor()
    check("dropdowns: Sort sorts", (await main.getByRole("combobox", { name: /^Sort: / }).innerText()) === "Title Z–A")
    await choose(page, main.getByRole("combobox", { name: /^Sort: / }), "Title A–Z")

    await page.locator(".night-sidebar").getByRole("button", { name: "Mix", exact: true }).click()
    await page.getByRole("button", { name: "Spell it out" }).click()
    await page.getByRole("button", { name: "Add filter", exact: true }).click()
    await dialog.getByRole("option", { name: "Last played", exact: true }).click()
    await dialog.getByRole("option", { name: "in the last", exact: true }).click()
    const amount = dialog.getByRole("spinbutton", { name: "Custom amount", exact: true })
    const look = () => amount.evaluate((el) => ({ line: getComputedStyle(el).outlineStyle, size: `${el.offsetWidth} x ${el.offsetHeight}` }))
    const calm = await look()
    await amount.focus()
    const lit = await look()
    check("dropdowns: the number beside them shows its focus, at the same size", calm.line === "none" && lit.line === "solid" && lit.size === calm.size, JSON.stringify([calm, lit]))
    const unit = dialog.getByRole("combobox", { name: "Custom unit", exact: true })
    await unit.focus()
    await page.keyboard.press("ArrowDown")
    await focusOn("days")
    await inWindow("in a popover")
    await page.keyboard.press("Escape")
    await gone()
    await sleep(300)
    check("dropdowns: Escape leaves the popover as it is", await unit.isVisible() && (await unit.innerText()) === "days")
    await choose(page, unit, "weeks")
    check("dropdowns: and a pick leaves it open", await unit.isVisible() && (await unit.innerText()) === "weeks")
  } finally {
    await page.setViewportSize(before)
  }
}

/** The list of columns over everything in a small window: by pointer and keyboard, and a column moved with either. */
async function columnList({ page }) {
  const before = page.viewportSize()
  const main = page.locator("[data-scroll-main]")
  const button = main.locator("button", { hasText: /^Columns$/ })
  const list = page.getByRole("dialog", { name: "Columns", exact: true })
  const gone = () => list.waitFor({ state: "detached" })
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement)
  const order = () => list.getByRole("checkbox").evaluateAll((all) => all.map((el) => el.getAttribute("aria-label")))
  const grip = (name) => list.getByRole("button", { name: `Move ${name}`, exact: true })
  const press = async (key) => {
    await page.keyboard.press(key)
    await sleep(350)
  }
  try {
    await page.setViewportSize({ width: 1000, height: 640 })
    await page.reload()
    await page.locator(".night-sidebar").getByRole("button", { name: "All Songs", exact: true }).click()
    await main.locator("tbody tr").first().waitFor()
    await button.click()
    await list.waitFor()
    await sleep(200)
    const seen = await list.evaluate((el) => {
      const { left, top, right, bottom } = el.getBoundingClientRect()
      const middle = (left + right) / 2
      const over = [top + 12, (top + bottom) / 2, bottom - 12].every((y) => el.contains(document.elementFromPoint(middle, y)))
      return { over, inside: left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight, left, top, right, bottom }
    })
    check("column-list: it lies whole within a small window, over everything", seen.over && seen.inside, JSON.stringify(seen))
    await press("Escape")
    await gone()
    check("column-list: Escape closes it, and the focus is back on the button", await focused(button))

    await button.click()
    await list.waitFor()
    await main.locator("h1").click()
    await gone()
    check("column-list: a press outside closes it", true)

    await button.focus()
    await page.keyboard.press("Enter")
    await list.waitFor()
    const was = await order()
    const [first, second] = was
    await grip(first).focus()
    await press("Space")
    await press("ArrowDown")
    await press("Escape")
    check("column-list: Escape puts back a column that is being moved, and leaves the list open",
      await list.isVisible() && (await order()).join() === was.join() && await focused(grip(first)), (await order()).join())
    await press("Space")
    await press("ArrowDown")
    await press("Space")
    const moved = await order()
    check("column-list: the keyboard moves a column", moved[0] === second && moved[1] === first && await list.isVisible(), moved.join())

    const from = await grip(second).boundingBox()
    const to = await grip(first).boundingBox()
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 8, { steps: 3 })
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2 + 4, { steps: 6 })
    await sleep(200)
    await page.mouse.up()
    await sleep(400)
    check("column-list: and so does the pointer", (await order()).join() === was.join() && await list.isVisible(), (await order()).join())

    await press("Escape")
    await gone()
    check("column-list: then Escape closes it", await focused(button))
  } finally {
    await page.setViewportSize(before)
  }
}

/** Albums and History that take their time: nothing at first, then gray shapes where the real ones come to stand. */
async function slowPages({ page, lib }) {
  await apiCall("POST", `/songs/${lib.get("len_300s.flac").id}/played`, { started_at: Math.floor(Date.now() / 1000), listened_ms: 200_000 })
  await page.reload()
  const side = page.locator(".night-sidebar")
  const go = (name) => side.getByRole("button", { name, exact: true }).click()
  const main = page.locator("[data-scroll-main]")
  const pages = [
    { name: "Albums", api: /\/api\/albums(\?|$)/, gray: ".wall-gray", real: ".mix-hit" },
    { name: "History", api: /\/api\/history\?/, gray: "[data-gray]", real: "[data-scroll-main] [data-at]" },
  ]
  for (const { name, api, gray, real } of pages) {
    // seen once, so that it is known how many there are
    await go(name)
    await page.locator(real).first().waitFor()
    await go("All Songs")
    await main.locator("tbody tr").first().waitFor()
    await sleep(500)
    const late = async (route) => {
      await sleep(2000)
      await route.continue()
    }
    await page.route(api, late)
    try {
      const after = await page.evaluate(({ name, gray }) => new Promise((done) => {
        const from = performance.now()
        const look = () => {
          const ms = performance.now() - from
          if (document.querySelector(gray) || ms > 1900) done(ms)
          else requestAnimationFrame(look)
        }
        ;[...document.querySelectorAll(".night-sidebar button")].find((b) => b.textContent.trim() === name).click()
        look()
      }), { name, gray })
      check(`slow-pages: ${name} shows nothing at first, then gray shapes`, after >= 390 && after < 1900, `after ${Math.round(after)} ms`)
      const box = (selector) => page.locator(selector).first().evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect()
        return [x, y, width, height].map(Math.round)
      })
      await sleep(300)
      const stood = await box(gray)
      await page.locator(real).first().waitFor()
      await sleep(500)
      const stands = await box(real)
      check(`slow-pages: the first of ${name} stands where its gray shape stood`, stood.every((v, i) => Math.abs(v - stands[i]) <= 1), `${stood} and ${stands}`)
      check(`slow-pages: and no gray shape of ${name} is left`, (await page.locator(gray).count()) === 0)
    } finally {
      await page.unroute(api, late)
    }
  }
}

/** Songs dragged from a list onto a playlist of the side bar; a click and the grip that sorts do what they did. */
async function dragToPlaylist({ page }) {
  await setCrossfade(page, 0)
  const songs = (await apiCall("GET", "/songs?limit=1000&sort=title&order=asc")).data.filter((s) => s.title.startsWith("Tone ")).slice(0, 4)
  const run = Date.now()
  const lists = []
  for (const name of [`e2e drag one ${run}`, `e2e drag three ${run}`]) lists.push((await apiCall("POST", "/playlists", { name })).data)
  const [one, three] = lists
  const main = page.locator("[data-scroll-main]")
  const side = page.locator(".night-sidebar")
  const chip = page.locator("[data-song-drag]")
  const row = (song) => main.locator(`tr[data-song-id="${song.id}"]`)
  const entry = (list) => side.locator(`[data-playlist="${list.id}"]`)
  const inside = async (list) => (await apiCall("GET", `/playlists/${list.id}`)).data.songs.map((s) => s.id).join()
  const ids = (list) => list.map((s) => s.id).join()
  const current = () => page.evaluate(() => window.__auroraTest.player.getState().currentSong?.id ?? null)
  const allSongs = async () => {
    await side.getByRole("button", { name: "All Songs", exact: true }).click()
    await page.getByPlaceholder(/^Search titles/).fill("Tone ")
    await main.locator("tbody tr").first().filter({ hasText: "Tone " }).waitFor()
    await row(songs[3]).waitFor()
    // the answer to the search draws the list anew
    await sleep(800)
  }
  const middle = async (what) => {
    const box = await what.boundingBox()
    return [box.x + box.width / 2, box.y + box.height / 2]
  }
  /** takes a row by its title and holds it at a point */
  const hold = async (song, to) => {
    await row(song).evaluate((tr) => tr.scrollIntoView({ block: "center" }))
    const [x, y] = await middle(row(song).getByText(song.title, { exact: true }).first())
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 10, y, { steps: 2 })
    await page.mouse.move(...to, { steps: 8 })
  }
  try {
    await page.reload()
    await allSongs()
    const before = await current()

    await entry(one).scrollIntoViewIfNeeded()
    await hold(songs[1], await middle(entry(one)))
    const lit = await side.locator("[data-playlist] > button:first-child").evaluateAll((all) => all.filter((b) => b.classList.contains("bg-[var(--fill-2)]")).length)
    check("drag: the chip names the playlist, which alone lights up", (await chip.innerText()) === `Add to ${one.name}` && lit === 1, `${await chip.innerText()}, ${lit} lit`)
    await page.mouse.up()
    await sleep(800)
    check("drag: the song is in the playlist", (await inside(one)) === `${songs[1].id}`, `[${await inside(one)}]`)
    check("drag: the chip is gone, and nothing was played", (await chip.count()) === 0 && (await current()) === before)

    // ticked in another order than the list's, and taken by one of them
    for (const i of [3, 0, 2]) await row(songs[i]).getByText(songs[i].title, { exact: true }).first().click({ modifiers: ["Control"] })
    const ticked = main.locator("tbody").getByRole("checkbox", { checked: true })
    const listed = await main.locator("tbody tr[data-selected]").evaluateAll((rows) => rows.map((r) => Number(r.dataset.songId)).join())

    const nowhere = await middle(side.getByRole("button", { name: "Settings", exact: true }))
    await hold(songs[2], nowhere)
    check("drag: ticked songs go together", (await chip.innerText()) === "3 songs", await chip.innerText())
    await page.mouse.up()
    await sleep(300)
    check("drag: let go elsewhere, nothing happens", (await ticked.count()) === 3 && (await row(songs[2]).isVisible()) && (await current()) === before && (await inside(three)) === "")

    await entry(three).scrollIntoViewIfNeeded()
    await hold(songs[2], await middle(entry(three)))
    await page.keyboard.press("Escape")
    await page.mouse.up()
    await sleep(300)
    check("drag: Escape puts them back and leaves the ticks", (await ticked.count()) === 3 && (await inside(three)) === "", `${await ticked.count()} ticked`)

    await hold(songs[2], await middle(entry(three)))
    await page.mouse.up()
    await sleep(1200)
    check("drag: three ticked songs are added in the list's order", (await inside(three)) === listed && listed.split(",").length === 3, `[${await inside(three)}] of [${listed}]`)
    check("drag: and the ticks are gone", (await ticked.count()) === 0)

    await page.reload()
    await allSongs()
    await row(songs[0]).getByText(songs[0].title, { exact: true }).first().click()
    await page.waitForFunction((id) => window.__auroraTest.player.getState().currentSong?.id === id, songs[0].id, { timeout: 5000 }).catch(() => {})
    check("drag: a click still plays", (await current()) === songs[0].id)
    await page.evaluate(() => window.__auroraTest.player.getState().stop())

    await row(songs[0]).click({ button: "right" })
    await page.getByRole("menuitem", { name: "Go to album" }).click()
    await row(songs[0]).waitFor()
    await sleep(800)
    // where covers stand above the list, its first song begins under the player
    await row(songs[0]).evaluate((el) => el.scrollIntoView({ block: "center" }))
    await hold(songs[0], nowhere)
    await page.keyboard.press("Escape")
    await page.mouse.up()
    await sleep(500)
    check("drag: Escape does not leave the album's page", await row(songs[0]).isVisible())

    await entry(three).getByText(three.name).click()
    const [first, second, third] = listed.split(",").map((id) => songs.find((s) => s.id === Number(id)))
    await row(third).waitFor()
    await sleep(500)
    const grip = await middle(main.getByRole("button", { name: `Move ${first.title}`, exact: true }))
    await page.mouse.move(...grip)
    await page.mouse.down()
    await page.mouse.move(grip[0], grip[1] + 10, { steps: 2 })
    await page.mouse.move(grip[0], (await middle(row(second)))[1] + 4, { steps: 8 })
    check("drag: the grip takes nothing to the side bar", (await chip.count()) === 0)
    await page.mouse.up()
    await sleep(800)
    check("drag: the grip still sorts", (await inside(three)) === ids([second, first, third]), `[${await inside(three)}]`)
  } finally {
    await page.mouse.up()
    for (const list of lists) await apiCall("DELETE", `/playlists/${list.id}`)
  }
}

/** Keys the listener chooses, in a real dialog with real focus. */
async function ownKeys({ page, lib }) {
  const list = page.getByRole("dialog")
  const cap = (action) => list.getByRole("button", { name: `Change the key for ${action}`, exact: true })
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label"))
  await playQueue(page, [lib.get("len_300s.flac"), lib.get("len_20s.flac")])
  await sleep(800)
  await page.keyboard.press("?")
  await cap("Next song").click()
  await page.keyboard.press("Space")
  await sleep(300)
  check("own-keys: Space keeps its place, and nothing pauses", (await list.innerText()).includes("Space always plays and pauses.") && (await readState(page)).isPlaying)
  check("own-keys: the keyboard is still on the key", (await focused()) === "Change the key for Next song" && !(await list.innerText()).includes("Press a key"), await focused())

  await cap("Next song").click()
  await page.mouse.click(5, 300)
  await sleep(400)
  check("own-keys: a click beside the list only ends the waiting", (await list.count()) === 1 && !(await list.innerText()).includes("Press a key"))
  await cap("Next song").click()
  await page.keyboard.press("Escape")
  await sleep(400)
  check("own-keys: so does Escape", (await list.count()) === 1 && (await cap("Next song").innerText()) === "N")

  await cap("Next song").click()
  await page.keyboard.press("p")
  await list.getByRole("button", { name: "Use it here" }).click()
  check("own-keys: a key in use is traded", (await cap("Next song").innerText()) === "P" && (await cap("Previous song").innerText()) === "N" && (await focused()) === "Change the key for Next song")
  await page.keyboard.press("Escape")
  await list.waitFor({ state: "detached" })
  await page.keyboard.press("p")
  await sleep(600)
  check("own-keys: and does the other thing from then on", (await readState(page)).queueIndex === 1, `song ${(await readState(page)).queueIndex}`)

  await page.keyboard.press("?")
  await list.getByRole("button", { name: "Reset keys" }).click()
  check("own-keys: Reset brings the usual ones back", (await cap("Next song").innerText()) === "N" && (await list.getByRole("button", { name: "Reset keys" }).count()) === 0)
  await page.keyboard.press("Escape")
}

/** The heads of Albums and Folders: what the search finds is what plays, and an album leaves the wall as it was. */
async function pageHeads({ page }) {
  await genreLibrary()
  await page.reload()
  const main = page.locator("[data-scroll-main]")
  const side = page.locator(".night-sidebar")
  const field = main.locator(".view-search input")
  const queued = () => page.evaluate(() => window.__auroraTest.player.getState().queue.map((s) => s.title).join())
  const names = () => page.locator(".wall-names p b").allInnerTexts()
  const cover = (name) => main.locator(`.mix-hit[aria-label^="Open ${name} by"]`)
  await side.getByRole("button", { name: "Albums", exact: true }).click()
  await cover("E2e One").waitFor()
  await field.fill("e2e mix")
  await main.getByText("3 albums", { exact: true }).waitFor()
  await main.getByRole("button", { name: "Play", exact: true }).click()
  await sleep(900)
  check("page heads: Play takes the albums found one after another", (await queued()) === "e2e mix 1,e2e mix 2,e2e mix 3,e2e mix 6,e2e mix 4,e2e mix 5", await queued())
  await main.getByRole("button", { name: "Shuffle albums" }).click()
  await sleep(900)
  const mixed = await queued()
  check("page heads: Shuffle leaves each album whole", mixed.split(",").length === 6 && mixed.includes("e2e mix 1,e2e mix 2,e2e mix 3") && mixed.includes("e2e mix 4,e2e mix 5"), mixed)

  await choose(page, main.getByRole("combobox", { name: /^Sort: / }), "Artist A–Z")
  await sleep(600)
  const stood = await names()
  await cover("E2e Two").click()
  await main.locator("h1").filter({ hasText: "E2e Two" }).waitFor()
  await main.getByRole("button", { name: "Back to Albums" }).click()
  await cover("E2e Two").waitFor()
  await sleep(500)
  check("page heads: back on the wall the search and the order are as they were",
    (await field.inputValue()) === "e2e mix" && (await main.getByRole("combobox", { name: "Sort: Artist A–Z" }).count()) === 1 && (await names()).join() === stood.join(), (await names()).join())
  await field.fill("no album is called this")
  await main.getByRole("button", { name: "Clear search" }).click()
  await cover("E2e One").waitFor()
  await choose(page, main.getByRole("combobox", { name: /^Sort: / }), "Album A–Z")

  await side.getByRole("button", { name: "All Songs", exact: true }).click()
  await main.locator(".view-search input").fill("e2e mix 4")
  await main.locator("tbody tr.song-row").filter({ hasText: "e2e mix 4" }).first().click({ button: "right" })
  await page.getByRole("menuitem", { name: "Show folder", exact: true }).click()
  const here = main.locator("[aria-current]")
  await here.waitFor()
  await sleep(900)
  const seen = await here.evaluate((row) => {
    const [at, view] = [row.getBoundingClientRect(), row.closest(".overflow-y-auto").getBoundingClientRect()]
    return at.top >= view.top - 1 && at.bottom <= view.bottom + 1
  })
  check("page heads: the tree has the folder shown in sight", seen)
  await field.fill("e2e two")
  await sleep(500)
  await main.getByRole("button", { name: "Play Folder" }).click()
  await sleep(900)
  check("page heads: Play in a folder takes what its search finds", (await queued()) === "e2e mix 4,e2e mix 5", await queued())
  await main.locator(".folder-tree button[title]").first().click()
  await sleep(500)
  check("page heads: another folder begins without the search", (await field.inputValue()) === "")
  await side.getByRole("button", { name: "All Songs", exact: true }).click()
  await main.locator(".view-search input").fill("")
}

/** Aurora on a touched screen: what is there for a mouse to find must not lie unseen under a finger. */
async function phoneTouch({ lib }) {
  const { browser, page } = await openApp({ phone: true })
  page.setDefaultTimeout(6000)
  try {
    const songs = ["len_300s.flac", "len_45s.flac", "len_20s.flac"].map((f) => lib.get(f))
    const state = () => page.evaluate(() => { const p = window.__auroraTest.player.getState(); return { songs: p.queue.length, at: p.queueIndex } })
    const tab = (name) => page.locator(".tab", { hasText: name }).tap()
    const library = async (name) => {
      await tab("Library")
      await page.locator(".night-drawer").getByRole("button", { name, exact: true }).tap()
      await sleep(900)
    }
    const wide = []
    for (const name of ["Mix", "Search", "Settings"]) {
      await tab(name)
      await sleep(700)
      wide.push(await page.evaluate(() => document.documentElement.scrollWidth))
    }
    check("phone: no page is wider than the screen", wide.every((w) => w <= 412), wide.join())

    await tab("Search")
    await page.locator(".view-search input").fill("tone")
    await library("All Songs")
    check("phone: All Songs ends the search", (await page.locator(".shelf-title h1").textContent()) === "All Songs" && !(await page.locator(".view-search").count()))
    await library("Folders")
    await page.locator(".folder-tree button[title]").first().tap()
    const box = await page.getByRole("switch", { name: "Include subfolders" }).boundingBox()
    check("phone: a switch keeps its shape", Math.round(box.width) === 40 && Math.round(box.height) === 24, JSON.stringify(box))

    await library("Albums")
    await page.locator('.night-main [aria-label^="Open "]').first().tap()
    await page.getByRole("button", { name: "Back to Albums" }).waitFor()
    await sleep(600)
    const name = await page.locator(".shelf-title").boundingBox()
    check("phone: an album's name has a line to itself", name.width >= 300, JSON.stringify(name))

    await playQueue(page, songs)
    await page.getByRole("button", { name: "Open Now Playing" }).first().tap()
    await page.getByRole("button", { name: "Open lyrics" }).waitFor()
    await sleep(900)
    const touch = await page.context().newCDPSession(page)
    const swipe = async (dx, dy) => {
      const at = (part) => [{ x: 206 + dx * part, y: 380 + dy * part }]
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) })
      for (let i = 1; i <= 8; i++) await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(i / 8) }).then(() => sleep(16))
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      await sleep(900)
      return page.evaluate(() => { const p = window.__auroraTest.player.getState(); return `${p.queueIndex} of ${p.queue.map((s) => s.id).join()}` })
    }
    const ids = songs.map((s) => s.id).join()
    check("phone: a swipe to the left plays the next song and moves none", (await swipe(-180, 0)) === `1 of ${ids}`)
    check("phone: a swipe to the right plays the one before", (await swipe(180, 0)) === `0 of ${ids}`)
    check("phone: at the start of the queue it stays", (await swipe(180, 0)) === `0 of ${ids}`)
    const back = page.getByRole("button", { name: "Back", exact: true })
    await swipe(0, 260)
    check("phone: a swipe down closes the song page", !(await back.isVisible()))
    await playQueue(page, songs.map((s) => ({ ...s, title: "The Lighthouse Keeper Counts Every Boat That Never Comes Home", artist: "The Wandering Orchestra of the Lower Northern Provinces", album: "Songs for a Very Long Winter Evening Beside the Harbor" })))
    await page.getByRole("button", { name: "Open Now Playing" }).first().tap()
    await sleep(900)
    const dots = await page.locator(".night-title .more").boundingBox()
    check("phone: beside the longest name its menu is on the screen", dots.x + dots.width <= 412, JSON.stringify(dots))
    const [next, title] = await page.evaluate(() => ['.night-queued[data-away="1"] .night-caption', ".night-title"].map((s) => document.querySelector(s).getBoundingClientRect().toJSON()))
    check("phone: the longest name leaves what comes next readable", title.top >= next.bottom, `${title.top} under ${next.bottom}`)
    await playQueue(page, songs)
    await page.getByRole("button", { name: "Open lyrics" }).tap()
    await sleep(900)
    const under = await page.locator(".night-queued:not([hidden])").evaluateAll((els) => els.map((el) => {
      const words = el.querySelector(".night-caption")
      return { dim: Number(getComputedStyle(el).opacity), words: words ? getComputedStyle(words).visibility : "hidden" }
    }))
    // in 3D the scene draws them, and dims them there
    const drawn = (await page.locator(".night-now[data-flat]").count()) === 0
    check("phone: under the lyrics the covers are dim and say nothing", under.length > 1 && under.every((u) => (drawn || u.dim <= 0.2) && u.words === "hidden"), JSON.stringify(under))
    await page.locator('.night-float button[aria-label*="yrics"]').tap()

    await page.getByRole("button", { name: "Open queue" }).tap()
    const row = page.locator(".side-panel [data-queue-at]").first()
    await row.waitFor()
    await sleep(500)
    await row.getByRole("button", { name: /^More for/ }).tap()
    check("phone: a queue row's menu takes it out of the queue", (await page.getByRole("menuitem", { name: "Remove from the queue" }).count()) === 1)
    await page.touchscreen.tap(206, 60)
    await page.getByRole("menu").waitFor({ state: "detached" })
    await sleep(400)
    const at = await row.boundingBox()
    // where Remove stands for a mouse
    await page.touchscreen.tap(at.x + at.width - 74, at.y + at.height / 2)
    await sleep(500)
    const after = await state()
    check("phone: a tap on the right of a queue row plays it", after.songs === 3 && after.at === 1, JSON.stringify(after))

    await row.getByRole("button", { name: /^More for/ }).tap()
    await page.getByRole("menuitem", { name: "Add to playlist" }).tap()
    const lists = page.getByRole("menu", { name: "Add to playlist" })
    const search = lists.getByRole("textbox")
    await search.waitFor()
    await sleep(300)
    check("phone: the playlists stand in the menu's place, not on it", (await page.locator(".app-menu:visible").count()) === 1)
    check("phone: the playlists come without a keyboard over them", !(await search.evaluate((el) => el === document.activeElement)))
    await search.tap()
    const { width, height } = page.viewportSize()
    // as high as a keyboard leaves it
    await page.setViewportSize({ width, height: Math.round(height * 0.6) })
    await sleep(400)
    check("phone: the playlists stay while the keyboard opens", await search.isVisible())
    await page.setViewportSize({ width, height })
    await lists.getByRole("button", { name: "Back to the menu" }).tap()
    const head = page.locator(".app-menu-head")
    await head.waitFor()
    await sleep(400)
    const finger = await page.context().newCDPSession(page)
    const pull = async (way) => {
      const { x, y } = await head.boundingBox()
      const at = (dy) => [{ x: x + 120, y: y + 10 + dy }]
      await finger.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) })
      for (let i = 1; i <= 8; i++) await finger.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at((way * i) / 8) }).then(() => sleep(30))
      // held still, so that it is no flick
      await sleep(150)
      await finger.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(way + 1) })
      await finger.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      await sleep(600)
      return page.locator(".app-menu").count()
    }
    check("phone: pulled a little, the menu comes back", (await pull(40)) === 1)
    check("phone: pulled down, it closes", (await pull(420)) === 0)

    // as low as the keyboard leaves a phone on its side, with what the system's own bars take
    await page.evaluate(() => document.documentElement.style.cssText += "--bar-top: 28px; --bar-bottom: 24px")
    await page.setViewportSize({ width: 914, height: 411 })
    const searchTab = page.locator(".tab", { hasText: "Search" })
    // the queue, then the song page
    for (let i = 0; i < 3 && !(await searchTab.isVisible()); i++) await page.keyboard.press("Escape").then(() => sleep(600))
    await searchTab.tap()
    await page.locator(".view-search input").waitFor()
    await page.setViewportSize({ width: 914, height: 150 })
    const onTop = () => page.locator(".view-search input").evaluate((field) => {
      const { x, y, width, height } = field.getBoundingClientRect()
      const hit = document.elementFromPoint(x + width / 2, y + height - 2)
      return hit === field ? "the field" : hit?.className
    })
    let topmost = await onTop()
    // the layout follows the new size a moment later
    for (let i = 0; i < 10 && topmost !== "the field"; i++) topmost = await sleep(100).then(onTop)
    check("phone: on its side, the opening keyboard brings nothing over the search field", topmost === "the field", String(topmost))
  } finally {
    await browser.close()
  }
}

const shot = async (page, name) => {
  if (!process.env.AURORA_E2E_SHOTS) return
  await sleep(900)
  await page.screenshot({ path: `${process.env.AURORA_E2E_SHOTS}/${name}.png` })
}

/** Switches YouTube on or off as the listener does, once yt-dlp is there. */
async function youTubeSwitch(page, on) {
  const settings = page.locator(".night-sidebar").getByRole("button", { name: "Settings", exact: true })
  // pressed on its own page, it leads back
  if (!(await settings.getAttribute("aria-current"))) await settings.click()
  await page.getByRole("navigation", { name: "Groups of settings" }).getByRole("button", { name: "Connections" }).click()
  const button = page.locator('[data-setting="youtube"]').getByRole("switch")
  await button.waitFor()
  if ((await button.getAttribute("aria-checked")) !== String(on)) await button.click()
  await page.waitForFunction(([el, want]) => el.getAttribute("aria-checked") === want, [await button.elementHandle(), String(on)])
}

/** YouTube through a stand-in for yt-dlp: off until it is switched on, and all the player does for a song from there. */
async function youTube({ page }) {
  const youtube = await fakeYouTube(8013)
  let saved = []
  const main = page.locator("[data-scroll-main]")
  const side = page.locator(".night-sidebar").getByRole("button", { name: "YouTube", exact: true })
  const row = (title) => main.locator(`[data-at][aria-label^="Play ${title} by"]`)
  const stop = () => page.evaluate(() => window.__auroraTest.player.getState().stop())
  const title = () => page.evaluate(() => window.__auroraTest.player.getState().currentSong?.title)
  const played = async (name) => {
    for (let i = 0; i < 100 && !((await title()) === name && (await readState(page)).seek > 0.3); i++) await sleep(100)
    return (await title()) === name && (await readState(page)).playingHowls >= 1
  }
  const type = (words) => main.locator(".view-search input").fill(words)
  try {
    youtube.installed(false)
    await page.locator(".night-sidebar").getByRole("button", { name: "Settings", exact: true }).click()
    await page.getByRole("navigation", { name: "Groups of settings" }).getByRole("button", { name: "Connections" }).click()
    const setting = page.locator('[data-setting="youtube"]')
    await setting.getByText("is not on this computer yet").waitFor()
    check("youtube: without yt-dlp it cannot be switched on, and is not in the side bar", (await setting.getByRole("switch").isDisabled()) && (await side.count()) === 0)
    await setting.scrollIntoViewIfNeeded()
    await shot(page, "01-settings-without-yt-dlp")
    youtube.installed(true)
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await youTubeSwitch(page, true)
    check("youtube: back from installing it, it can be", true)
    await shot(page, "02-settings-with-yt-dlp")

    await side.click()
    await main.getByText("Search YouTube for a song or an artist.").waitFor()
    check("youtube: yt-dlp is not started before something is searched for", youtube.asked().length === 0, youtube.asked().join())
    await shot(page, "03-empty")
    // where no scenario before this one has played anything
    if (!(await apiCall("GET", "/history")).data.length) {
      await main.getByRole("button", { name: "Find some" }).click()
      await main.getByText("Play a few songs first").waitFor()
    }
    const song = { external_id: youtube.id(1), title: "Paper Lanterns Tide", artist: "Mira Vale", duration: 30 }
    await apiCall("POST", "/addons/aurora.youtube/heard", { song, started_at: Math.floor(Date.now() / 1000) - 600, listened_ms: 30_000 })
    await main.getByRole("button", { name: "Find some" }).click()
    await main.getByRole("heading", { name: /^Because you play / }).first().waitFor({ timeout: 20_000 })
    check("youtube: on a press it finds songs like those played most", (await main.locator("[data-at]").count()) > 0 && (await main.getByRole("button", { name: "Others" }).count()) === 1)
    await shot(page, "03b-new-to-you")
    await type("tide")
    await row("Night Bus Home").waitFor()
    const found = await main.locator("[data-at] p:first-child").allInnerTexts()
    check("youtube: songs of checked channels first, and none that lasts an hour", found.length === 9 && found[0] === "Paper Lanterns Tide" && found.at(-1).startsWith("Somebody hums"), found.join(" | "))
    await shot(page, "04-results")

    await setCrossfade(page, 0, "linear", true)
    await setRepeat(page, "none")
    const sound = page.waitForResponse((r) => r.url().includes(`/listen/${youtube.id(1)}`))
    await row("Paper Lanterns Tide").click()
    check("youtube: a song plays", await played("Paper Lanterns Tide"))
    check("youtube: as Opus, which this window can play", (await (await sound).headerValue("content-type")) === "audio/webm")
    for (let i = 0; i < 40 && !youtube.asked().at(-1).endsWith(`v=${youtube.id(0)}`); i++) await sleep(100)
    const names = await page.evaluate(() => window.__auroraTest.player.getState().queue.map((s) => s.title))
    check("youtube: similar songs follow it, not the others that were found", names.length === 12 && names[1] === "Slow Harbour" && names.includes("Low Lantern"), names.join(" | "))
    check("youtube: the next one is asked for while it plays", youtube.asked().at(-1).endsWith(`v=${youtube.id(0)}`), youtube.asked().join())
    await shot(page, "05-playing")
    const before = youtube.asked().length
    await skipAhead(page, 1)
    await sleep(800)
    check("youtube: a jump asks for no new address", youtube.asked().length === before && (await readState(page)).seek > 4, `${(await readState(page)).seek}`)

    await main.getByRole("button", { name: "Add Night Bus Home to library" }).click()
    await main.getByRole("button", { name: "Night Bus Home is in your library" }).waitFor()
    saved = (await apiCall("GET", "/songs?limit=1000")).data.filter((s) => s.source === "addon:aurora.youtube")
    check("youtube: only what was added is in the library", saved.map((s) => s.title).join() === "Night Bus Home", saved.map((s) => s.title).join())
    await stop()
    await row("Night Bus Home").click()
    check("youtube: a song that was added plays", await played("Night Bus Home"))
    const chained = await sample(page, 7000)
    const heard = [...new Set(chained.map((s) => s.queueIndex))]
    check("youtube: the next one follows without a gap", heard.join() === "0,1" && longestFreeze(chained) < 1000, chained.map((s) => `${s.queueIndex}:${s.seek.toFixed(1)}`).join(" "))

    await stop()
    await setCrossfade(page, 3, "linear", true)
    await row("Second Floor").click()
    await played("Second Floor")
    await skipAhead(page, 3)
    const faded = await sample(page, 5000, 100)
    check("youtube: two songs fade into each other", faded.some((s) => s.playingHowls === 2), faded.map((s) => `${s.queueIndex}:${s.playingHowls}`).join(" "))
    await setCrossfade(page, 0, "linear", true)

    // switched off and on, the server holds no song of it any more
    const letGo = async () => {
      await stop()
      await apiCall("PATCH", "/addons/aurora.youtube", { enabled: false })
      await apiCall("PATCH", "/addons/aurora.youtube", { enabled: true })
    }
    await letGo()
    youtube.state.cut = true
    await row("Second Floor").click()
    const through = await sample(page, 12_000)
    check("youtube: a song that breaks off goes on where it was", through.at(-1).seek > 9 && through.every((s, i) => !i || s.seek >= through[i - 1].seek - 1), `at ${through.at(-1).seek.toFixed(1)} s`)

    await letGo()
    youtube.state.ended.add(5)
    await row("Second Floor").click()
    check("youtube: an address that has run out is asked for anew", await played("Second Floor"))

    await stop()
    youtube.gone([10, 7])
    // its address may have been asked for while the song before it played, and would still work
    youtube.state.ended.add(7)
    await type("tide ")
    await row("Glasshouse").click()
    check("youtube: a song that is gone is passed over", await played("Slow Harbour"))
    check("youtube: and says so", (await page.getByText('Could not play "Glasshouse". YouTube does not have this song any more, or not here.').count()) === 1)
    const waits = () => page.evaluate(() => window.__auroraTest.player.getState().queue.findIndex((s) => s.title.startsWith("Somebody")))
    const at = await waits()
    await page.evaluate((to) => window.__auroraTest.player.getState().jumpTo(to), at - 1)
    for (let i = 0; i < 50 && (await waits()) >= 0; i++) await sleep(100)
    check("youtube: one that is gone and comes next leaves the queue in time", at > 1 && (await waits()) < 0, `${at}`)

    await stop()
    youtube.mode("offline")
    await type("lamps")
    await main.getByText("YouTube cannot be reached.").waitFor()
    await shot(page, "06-offline")
    youtube.mode("old")
    await main.getByRole("button", { name: "Try again" }).click()
    await main.getByText("YouTube refused yt-dlp, which probably has to be updated.").waitFor()
    await shot(page, "07-out-of-date")
    youtube.mode("slow")
    await main.getByRole("button", { name: "Try again" }).click()
    await sleep(600)
    await shot(page, "08-slow")
    await row("Copper Sky Tide").waitFor()
    check("youtube: and it is there again once yt-dlp works", true)
    youtube.mode("")

    await youTubeSwitch(page, false)
    check("youtube: switched off, it leaves the side bar", (await side.count()) === 0)
  } finally {
    await stop().catch(() => {})
    for (const song of saved) await apiCall("DELETE", `/songs/${song.id}`)
    await apiCall("PATCH", "/addons/aurora.youtube", { enabled: false }).catch(() => {})
    await youtube.end()
  }
}

/** What a playlist brings in plays from YouTube while it is on, as songs of the library; one that is not there is passed over. */
async function broughtIn({ page, lib }) {
  const youtube = await fakeYouTube(8013)
  const [song, other] = [lib.get("len_20s.flac"), lib.get("len_300s.flac")]
  const name = `e2e gray ${Date.now()}`
  const form = new FormData()
  const table = ["Title,Artist,Duration (ms),Album", `"Salt on the Window","Tessa Tide",5000,"Low Water (Original Motion Picture Soundtrack)"`, `"Nowhere To Be Found","Nobody",200000,`,
    `"Second Floor","Tide Parade",20000,"Low Water"`, `"${song.title}","${song.artist}",${(song.duration ?? 0) * 1000},`, `"${other.title} (Remastered 2011)","${other.artist}",,`, `"Undertow","Somebody else",45000,`].join("\n")
  form.append("file", new Blob([table]), `${name}.csv`)
  const headers = TOKEN ? { "X-Aurora-Token": TOKEN } : {}
  const { data: list } = await (await fetch(`${API}/api/playlists/import`, { method: "POST", body: form, headers })).json()
  const state = () => page.evaluate(() => {
    const { currentSong, queue } = window.__auroraTest.player.getState()
    return { title: currentSong?.title, cover: currentSong?.artwork_url, queue: queue.map((s) => s.title) }
  })
  const row = (title) => page.locator("[data-scroll-main] tr", { has: page.getByText(title, { exact: true }) })
  const until = async (done) => {
    for (let i = 0; i < 100 && !(await done()); i++) await sleep(100)
    return done()
  }
  const online = async () => (await apiCall("GET", "/songs?limit=1000")).data.filter((s) => s.source === "addon:aurora.youtube")
  try {
    await apiCall("PATCH", "/addons/aurora.youtube", { enabled: true })
    await page.reload()
    await setCrossfade(page, 0)
    await setRepeat(page, "none")
    await page.locator(".night-sidebar").getByText(name, { exact: true }).click()
    await row("Salt on the Window").getByText("YouTube", { exact: true }).waitFor()
    const cells = await row("Second Floor").locator("td").allInnerTexts()
    check("brought-in: its columns say what the list said", cells.includes("0:20"), cells.join(" | "))
    check("brought-in: yt-dlp is not started before a row plays", youtube.asked().length === 0, youtube.asked().join())
    await shot(page, "09-brought-in")

    // from its album's page, which reads its songs by itself
    await page.locator(".night-sidebar").getByRole("button", { name: "Albums", exact: true }).click()
    await page.locator('.mix-hit[aria-label^="Open Low Water by"]').click()
    await row("Second Floor").waitFor()
    await row("Salt on the Window").click()
    check("brought-in: a film and its soundtrack are one album, and a cover found there is shown at once", await until(async () => (await row("Salt on the Window").locator("img").count()) === 1))
    await sleep(2500)
    await shot(page, "09-brought-in-album")
    await row("Salt on the Window").click({ button: "right" })
    await shot(page, "09-brought-in-menu")
    await page.keyboard.press("Escape")
    await page.evaluate(() => window.__auroraTest.player.getState().stop())
    await page.locator(".night-sidebar").getByText(name, { exact: true }).click()

    await row("Salt on the Window").click()
    check("brought-in: a song from the list plays", await until(async () => (await state()).title === "Salt on the Window" && (await readState(page)).seek > 0.3))
    check("brought-in: with the songs around it, but not the one that has a question", (await state()).queue.join() === `Salt on the Window,Nowhere To Be Found,Second Floor,${song.title},Undertow`, (await state()).queue.join())
    check("brought-in: its cover comes while it plays", await until(async () => !!(await state()).cover) && (await row("Salt on the Window").locator("img").count()) === 1)
    await row("Nowhere To Be Found").getByText("Not found on YouTube").waitFor()
    const heard = await sample(page, 6500)
    const titles = (await state()).title
    check("brought-in: one that is not there is passed over without a word or a gap", titles === "Second Floor" && longestFreeze(heard) < 1500 && (await page.getByText("Could not play").count()) === 0, `${titles}, ${longestFreeze(heard)} ms`)
    await shot(page, "10-brought-in-playing")

    const before = youtube.asked().length
    await page.evaluate(() => window.__auroraTest.player.getState().stop())
    await row("Salt on the Window").click()
    await until(async () => (await readState(page)).seek > 0.3)
    check("brought-in: what was found is not searched for again", !youtube.asked().slice(before).some((what) => what.startsWith("ytsearch") && what.includes("Salt")), youtube.asked().slice(before).join())

    await page.evaluate(() => window.__auroraTest.player.getState().stop())
    await row("Undertow").click()
    await page.getByText('Could not play "Undertow". YouTube has nothing that surely is this song.').waitFor()
    check("brought-in: another artist's song of that name is not taken", true)

    await row("Second Floor").click({ button: "right" })
    await page.getByRole("menuitem", { name: "Tags" }).click()
    await page.getByPlaceholder(/tag/i).last().fill("e2e rainy")
    await page.keyboard.press("Enter")
    await row("Second Floor").getByText("e2e rainy").waitFor()
    for (let i = 0; i < 3 && await page.locator(".app-menu-backdrop").count(); i++) await page.keyboard.press("Escape").then(() => sleep(300))
    const [tagged] = (await online()).filter((s) => s.title === "Second Floor")
    check("brought-in: it takes a tag of the listener's own", tagged.tags.join() === "e2e rainy", JSON.stringify(tagged.tags))

    await youTubeSwitch(page, false)
    await page.locator(".night-sidebar").getByText(name, { exact: true }).click()
    await row("Salt on the Window").waitFor()
    check("brought-in: switched off, it is gray", (await row("Salt on the Window").evaluate((el) => getComputedStyle(el).opacity)) < 0.9)
    await page.evaluate(() => window.__auroraTest.player.getState().stop())
    await row("Salt on the Window").click()
    await sleep(300)
    check("brought-in: switched off, it is not played", !(await state()).title, (await state()).title)

    await apiCall("DELETE", `/playlists/${list.playlist_id}`)
    check("brought-in: deleted, the list takes along what was never played nor tagged", (await online()).map((s) => s.title).sort().join() === "Salt on the Window,Second Floor", (await online()).map((s) => s.title).join())
  } finally {
    await page.evaluate(() => window.__auroraTest.player.getState().stop()).catch(() => {})
    await apiCall("DELETE", `/playlists/${list.playlist_id}`).catch(() => {})
    for (const { id } of await online()) await apiCall("DELETE", `/songs/${id}`)
    await apiCall("PATCH", "/addons/aurora.youtube", { enabled: false }).catch(() => {})
    await youtube.end()
  }
}

/** Songs from YouTube stay once they have played, if that is wanted: they play without yt-dlp and any connection. */
async function keepPlayed({ page }) {
  const youtube = await fakeYouTube(8013)
  const name = `e2e stays ${Date.now()}`
  const form = new FormData()
  form.append("file", new Blob([`Title,Artist,Duration (ms)\n"Salt on the Window","Tessa Tide",5000\n"Second Floor","Tide Parade",20000`]), `${name}.csv`)
  const { data: list } = await (await fetch(`${API}/api/playlists/import`, { method: "POST", body: form, headers: TOKEN ? { "X-Aurora-Token": TOKEN } : {} })).json()
  const row = (title) => page.locator("[data-scroll-main] tr", { has: page.getByText(title, { exact: true }) })
  const open = () => page.locator(".night-sidebar").getByText(name, { exact: true }).click()
  const stop = () => page.evaluate(() => window.__auroraTest.player.getState().stop())
  const setting = page.locator('[data-setting="keep-played"]')
  const kept = async () => (await apiCall("GET", "/kept/played")).data
  const until = async (done) => {
    for (let i = 0; i < 100 && !(await done()); i++) await sleep(100)
    return done()
  }
  const plays = (title) => until(async () => (await page.evaluate(() => window.__auroraTest.player.getState().currentSong?.title)) === title && (await readState(page)).seek > 0.3)
  try {
    await page.reload()
    await youTubeSwitch(page, false)
    check("keep-played: nothing is offered while YouTube is off", (await setting.count()) === 0)
    await youTubeSwitch(page, true)
    await setting.getByRole("switch").click()
    await setting.getByText("Nothing is saved yet.").waitFor()
    await shot(page, "16-keep-played")
    await open()
    await setCrossfade(page, 0)
    await setRepeat(page, "one")
    await row("Second Floor").click()
    check("keep-played: a song that plays is saved, and the one that comes next is not", await plays("Second Floor") && await until(async () => (await kept()).songs === 1), JSON.stringify(await kept()))
    await stop()

    youtube.installed(false)
    // switched off and on, nothing is held in memory any more
    for (const enabled of [false, true]) await apiCall("PATCH", "/addons/aurora.youtube", { enabled })
    await page.reload()
    await open()
    await row("Second Floor").getByRole("img", { name: "Kept on this computer" }).waitFor()
    const words = await page.locator("[data-scroll-main] header").innerText()
    check("keep-played: without yt-dlp the kept song stays, and the other is gray", words.includes("2 songs") && (await row("Salt on the Window").evaluate((el) => getComputedStyle(el).opacity)) < 0.9, words)
    // the server may still hold a song of the scenario before this one
    const of = youtube.state.heard[0]
    const asked = () => youtube.state.heard.filter((song) => song === of).length
    const before = asked()
    await row("Second Floor").click()
    check("keep-played: without yt-dlp it plays, and nobody is asked for it", await plays("Second Floor") && asked() === before, `${youtube.state.heard}, ${before} of them for it before`)
    check("keep-played: with its cover", await row("Second Floor").locator("img").evaluate((img) => img.complete && img.naturalWidth > 0))
    await shot(page, "17-kept-row")
    await stop()
    await row("Salt on the Window").click()
    await sleep(300)
    check("keep-played: the one that is not kept does not play", !(await page.evaluate(() => window.__auroraTest.player.getState().currentSong)))

    youtube.installed(true)
    await youTubeSwitch(page, true)
    await setting.getByText("1 song,").waitFor()
    await setting.getByRole("switch").click()
    check("keep-played: switched off, its file stays", await until(async () => { const now = await kept(); return !now.on && now.songs === 1 }), JSON.stringify(await kept()))
  } finally {
    await stop().catch(() => {})
    await setRepeat(page, "none").catch(() => {})
    await apiCall("PUT", "/kept/played", { on: false }).catch(() => {})
    await apiCall("DELETE", `/playlists/${list.playlist_id}`)
    await apiCall("PATCH", "/addons/aurora.youtube", { enabled: false }).catch(() => {})
    await youtube.end()
  }
}

/** Every 50 ms what can be heard: which song each player that moves plays, where, and how loud. */
const listenFor = (page, ms) => page.evaluate(async (ms) => {
  const out = []
  const stood = new Map()
  for (const end = performance.now() + ms; performance.now() < end; await new Promise((done) => setTimeout(done, 50))) {
    const nodes = (window.Howler?._howls ?? []).flatMap((h) => h._sounds.map((s) => s._node)).filter((n) => n && !n.paused && n.src)
    const { currentSong, isBuffering } = window.__auroraTest.player.getState()
    const heard = nodes.filter((n) => n.currentTime !== (stood.get(n) ?? n.currentTime))
      .map((n) => ({ song: decodeURIComponent(/\/(?:songs|listen)\/([^/?]+)/.exec(n.src)?.[1] ?? ""), at: n.currentTime, loud: n.volume }))
    for (const n of nodes) stood.set(n, n.currentTime)
    out.push({ t: performance.now(), song: String(currentSong?.id), waits: isBuffering, heard })
  }
  return out
}, ms)

/** The longest silence from the first sound of the current song on, in ms. */
function longestHole(moments) {
  let [hole, last] = [0, null]
  for (const { t, song, heard } of moments) {
    if (last === null && !heard.some((h) => h.song === song)) continue
    if (heard.some((h) => h.loud > 0.01) || last === null) last = t
    hole = Math.max(hole, t - last)
  }
  return last === null ? Infinity : Math.round(hole)
}

/** Songs from YouTube sound like files, though it sends a whole song slower than it plays. */
async function onlineSound({ page }) {
  const youtube = await fakeYouTube(8013)
  Object.assign(youtube.state, { delay: 800, whole: 9_000, rate: 40_000 })
  const name = `e2e online ${Date.now()}`
  const songs = [["Slow Harbour", "Marlo Finch"], ["Copper Sky Tide", "The Low Lamps"], ["Glasshouse", "Mina Tide"], ["Undertow", "Marlo Finch"], ["Rain Check Tide", "Oro Lind"]]
  const form = new FormData()
  form.append("file", new Blob([["Title,Artist,Duration (ms)", ...songs.map(([title, artist]) => `"${title}","${artist}",45000`)].join("\n")]), `${name}.csv`)
  const headers = TOKEN ? { "X-Aurora-Token": TOKEN } : {}
  const { data: list } = await (await fetch(`${API}/api/playlists/import`, { method: "POST", body: form, headers })).json()
  const player = (what, ...args) => page.evaluate(([what, args]) => window.__auroraTest.player.getState()[what](...args), [what, args])
  const current = () => page.evaluate(() => window.__auroraTest.player.getState().currentSong)
  const row = (title) => page.locator("[data-scroll-main] tr", { has: page.getByText(title, { exact: true }) })
  const sounds = async (title) => {
    for (let i = 0; i < 100 && !((await current())?.title === title && (await readState(page)).seek > 0.3); i++) await sleep(100)
  }
  const levels = new Map()
  const hear = async (answer) => {
    const of = /\/songs\/(\d+)\/levels/.exec(answer.url())?.[1]
    if (of && answer.ok()) levels.set(decodeURIComponent(of), [...(levels.get(decodeURIComponent(of)) ?? []), (await answer.json().catch(() => null))?.data])
  }
  page.on("response", hear)
  try {
    await apiCall("PATCH", "/addons/aurora.youtube", { enabled: true })
    await page.reload()
    await setCrossfade(page, 5)
    await setRepeat(page, "none")
    await page.locator(".night-sidebar").getByText(name, { exact: true }).click()
    await row("Slow Harbour").click()
    await sounds("Slow Harbour")
    const cover = async () => {
      for (let i = 0; i < 15 && !(await current()).artwork_url; i++) await sleep(100)
      return !!(await current()).artwork_url
    }
    check("online-sound: its cover is there as soon as it sounds", await cover())
    youtube.state.rate = 10
    let waits = false
    for (let i = 0; i < 120 && !waits; i++) {
      await sleep(100)
      waits = await page.evaluate(() => window.__auroraTest.player.getState().isBuffering)
    }
    check("online-sound: a song that runs dry says that it waits", waits)
    youtube.state.rate = 0
    const { seek: stood } = await readState(page)
    await sleep(2500)
    check("online-sound: and goes on from there", (await readState(page)).seek > stood + 1, `${stood} to ${(await readState(page)).seek}`)

    // switched off and on, the server holds no song of it any more
    const letGo = async () => {
      await apiCall("PATCH", "/addons/aurora.youtube", { enabled: false })
      await apiCall("PATCH", "/addons/aurora.youtube", { enabled: true })
    }
    await letGo()
    await row("Copper Sky Tide").click()
    await sleep(500)
    await player("toggleShuffle")
    const shuffled = await listenFor(page, 7000)
    check("online-sound: chosen, and shuffled at once, a song plays without a hole", (await current()).title === "Copper Sky Tide" && longestHole(shuffled) < 400, `${longestHole(shuffled)} ms`)
    const own = levels.get(String((await current()).id)) ?? []
    check("online-sound: the sky knows how loud it is within seconds, and then to its end", own.at(-1)?.whole === true, JSON.stringify(own.map((l) => l?.whole)))

    for (let i = 0; i < 3; i++) {
      await player("jumpTo", [3, 2, 4][i])
      await sleep(150)
    }
    const last = await current()
    const through = await listenFor(page, 6000)
    const others = new Set(through.slice(-10).flatMap((m) => m.heard.map((h) => h.song)))
    check("online-sound: three songs further at once, only the last one plays, without a hole", longestHole(through) < 400 && [...others].join() === String(last.id), `${longestHole(through)} ms, ${[...others].join()}`)

    await letGo()
    await player("jumpTo", 1)
    await sleep(200)
    const seek = page.locator('input[type="range"][aria-label="Seek"]').first()
    await seek.evaluate((input) => input.focus())
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("ArrowRight")
      await sleep(150)
    }
    const jumped = await listenFor(page, 4000)
    const song = String((await current()).id)
    const places = jumped.flatMap((m) => m.heard.filter((h) => h.song === song).map((h) => h.at))
    check("online-sound: jumps while it is still coming are one jump, to the last place", places.length > 10 && places.every((at) => at > 19), `${places.length} at ${places.filter((_, i) => i % 8 === 0).map((at) => at.toFixed(1)).join(" ")}`)
  } finally {
    page.off("response", hear)
    await player("stop").catch(() => {})
    await page.evaluate(() => window.__auroraTest.player.setState({ shuffle: false })).catch(() => {})
    await apiCall("DELETE", `/playlists/${list.playlist_id}`)
    await apiCall("PATCH", "/addons/aurora.youtube", { enabled: false }).catch(() => {})
    await youtube.end()
  }
}

/** All songs a playlist brought in are looked for on YouTube by the server; one is chosen by hand; their words are looked up. */
async function findAll({ page }) {
  const youtube = await fakeYouTube(8013)
  const name = `e2e find ${Date.now()}`
  const form = new FormData()
  const table = ["Title,Artist,Album,Duration (ms)", `"Low Lantern (From ""Salt Harbor"")","Nobody Known","Hits",45000`, `"Salt on the Window","Tessa Tide","",5000`,
    `"Nowhere To Be Found","Nobody","",45000`, `"Second Floor","Tide Parade","",20000`].join("\n")
  form.append("file", new Blob([table]), `${name}.csv`)
  const { data: list } = await (await fetch(`${API}/api/playlists/import`, { method: "POST", body: form, headers: TOKEN ? { "X-Aurora-Token": TOKEN } : {} })).json()
  const main = page.locator("[data-scroll-main]")
  const side = page.locator(".night-sidebar").getByText(name, { exact: true })
  const row = (title) => main.locator("tr", { has: page.getByText(title, { exact: true }) })
  const line = main.locator("[data-find-missing]")
  const find = line.getByRole("button", { name: "Look all up" })
  const title = () => page.evaluate(() => window.__auroraTest.player.getState().currentSong?.title)
  const plays = async (name) => {
    for (let i = 0; i < 100 && !((await title()) === name && (await readState(page)).seek > 0.3); i++) await sleep(100)
    return (await title()) === name && (await readState(page)).playingHowls >= 1
  }
  const looked = []
  const lyrics = createServer((req, res) => {
    looked.push(new URL(req.url, "http://x").searchParams.get("q"))
    res.setHeader("content-type", "application/json")
    res.end(JSON.stringify([{ trackName: "Low Lantern", artistName: "Ines", albumName: "Salt Harbor", duration: 45, syncedLyrics: "[00:00.00]a lantern over the water\n[00:30.00]and nobody rows" }]))
  })
  await new Promise((done) => lyrics.listen(Number(new URL(process.env.AURORA_LRCLIB_URL).port), "127.0.0.1", done))
  try {
    await apiCall("PATCH", "/addons/aurora.youtube", { enabled: true })
    await page.reload()
    await setCrossfade(page, 0)
    await side.click()
    await line.getByText("4 songs play from YouTube.").waitFor()
    await shot(page, "11-find-button")
    youtube.mode("refused")
    await find.click()
    await line.getByText(/YouTube refuses more searches for now, after 0 of 4/).waitFor()
    check("find-all: it says so when YouTube refuses, and asks no more", youtube.asked().length === 1, youtube.asked().join())
    await shot(page, "12-find-refused")
    await line.getByRole("button", { name: "Stop" }).click()
    youtube.mode("")
    await find.click()
    await line.getByText("Looking on YouTube: 1 of 4").waitFor()
    await shot(page, "13-find-progress")
    await line.getByRole("button", { name: "Stop" }).click()
    await sleep(2500)
    const before = youtube.asked().length
    await sleep(2500)
    check("find-all: stopped, it asks no more", youtube.asked().length === before, youtube.asked().join())
    await find.click()
    // without the page
    await page.locator(".night-sidebar").getByRole("button", { name: "Albums", exact: true }).click()
    await sleep(4000)
    await side.click()
    await page.getByText("3 of 4 songs found on YouTube").waitFor()
    check("find-all: when all were looked up, nothing is offered any more", (await line.count()) === 0)
    await row('Low Lantern (From "Salt Harbor")').locator("img").waitFor()
    check("find-all: a film's song is found by its film", true)
    check("find-all: what was found is asked for once", youtube.asked().filter((what) => what.includes("low lantern")).length === 1, youtube.asked().join())
    await page.reload()
    await side.click()
    await row("Nowhere To Be Found").getByText("Not found on YouTube").waitFor()
    check("find-all: what was not found is still known after a restart", true)
    await shot(page, "14-find-done")

    await row("Nowhere To Be Found").click({ button: "right" })
    await page.getByRole("menuitem", { name: "Choose on YouTube…" }).click()
    await main.getByText("Which one is “Nowhere To Be Found” by Nobody?").waitFor()
    await main.locator(".view-search input").fill("rain check")
    await shot(page, "15-choose")
    await main.getByRole("button", { name: "Use this one: Rain Check Tide" }).click()
    await row("Nowhere To Be Found").getByText("YouTube", { exact: true }).waitFor()
    await row("Nowhere To Be Found").click()
    check("find-all: the song that was chosen plays for the row", (await plays("Nowhere To Be Found")) && youtube.state.heard.includes(6), youtube.state.heard.join())

    await page.evaluate(() => window.__auroraTest.settings.getState().setLyricsOnlineLookup(false))
    await row('Low Lantern (From "Salt Harbor")').click()
    await plays('Low Lantern (From "Salt Harbor")')
    await pressBar(page, "Open")
    await sleep(900)
    await page.getByRole("button", { name: "Open lyrics" }).click()
    await sleep(600)
    check("find-all: no words are looked up while that is off", looked.length === 0, looked.join())
    await page.evaluate(() => window.__auroraTest.settings.getState().setLyricsOnlineLookup(true))
    await page.locator(".sky-lyrics").getByText("a lantern over the water").waitFor()
    check("find-all: words are looked up by the names of the song", looked.join() === "low lantern salt harbor", looked.join())
    await shot(page, "16-words")
  } finally {
    await page.evaluate(() => {
      window.__auroraTest.player.getState().stop()
      window.__auroraTest.settings.getState().setLyricsOnlineLookup(false)
    }).catch(() => {})
    await apiCall("DELETE", `/playlists/${list.playlist_id}`)
    await apiCall("PATCH", "/addons/aurora.youtube", { enabled: false }).catch(() => {})
    await new Promise((done) => { lyrics.close(done); lyrics.closeAllConnections() })
    await youtube.end()
  }
}

/** Every sound the window makes now: how loud, and whether its place moves. */
const sounds = (page) => page.evaluate(() => (window.Howler?._howls ?? []).flatMap((howl) => howl._sounds
  .filter((sound) => sound._node && !sound._node.paused)
  .map(({ _node: node }) => ({ volume: node.volume, muted: node.muted, at: node.currentTime, waits: howl._queue.length }))))

/** The next song is ready, but the place it begins at is not, and comes only after the fade: it is heard all the same. */
async function lateStart({ page: first, lib }) {
  const line = createServer((req, res) => {
    const from = Number(/bytes=(\d+)/.exec(req.headers.range ?? "")?.[1] ?? 0)
    const asked = request(API + req.url, { method: req.method, headers: { ...req.headers, host: new URL(API).host } }, async (answer) => {
      res.writeHead(answer.statusCode, answer.headers)
      const sound = /\/stream/.test(req.url)
      if (sound && from > 0) await sleep(2500)
      try {
        for await (const chunk of answer) {
          res.write(chunk)
          if (sound && !from) await sleep(120)
        }
        res.end()
      } catch { /* the window wants no more of it */ }
    })
    asked.on("error", () => res.destroy())
    res.on("close", () => asked.destroy())
    req.pipe(asked)
  })
  await new Promise((done, fail) => line.once("error", fail).listen(8014, "127.0.0.1", done))
  // a window of its own: what it is told at its start holds for good
  const page = await first.context().browser().newPage()
  try {
    await page.addInitScript((address) => { window.__AURORA_BASE_URL__ = address; localStorage.setItem("aurora-welcome-dismissed", "1") }, "http://127.0.0.1:8014")
    await page.goto(first.url())
    await page.waitForFunction(() => window.__auroraTest !== undefined)
    await page.evaluate(() => window.__auroraTest.settings.setState({ respectTrims: true }))
    for (const [i, curve] of ["equalpower", "linear", "lagged", "overlap"].entries()) {
      await setCrossfade(page, 2, curve)
      await page.evaluate(() => window.__auroraTest.player.getState().setVolume(0.8))
      await playQueue(page, [lib.get("len_20s.flac"), { ...lib.get("len_300s.flac"), start_time_ms: 250_000 + i * 1000 }])
      await page.waitForFunction(() => window.__auroraTest.player.getState().queueIndex === 1, null, { timeout: 40_000 })
      await page.waitForFunction(() => (window.Howler?._howls ?? []).some((h) => h._sounds.some((x) => x._node && !x._node.paused && x._node.currentTime > 250.3)), null, { timeout: 30_000 })
      await sleep(2000)
      const now = await sounds(page)
      check(`late start, ${curve}: the next song is heard`, now.length === 1 && now[0].volume > 0.7 && now[0].at > 251, JSON.stringify(now))
      await page.evaluate(() => window.__auroraTest.player.getState().stop())
    }
  } finally {
    await page.close()
    line.close()
    line.closeAllConnections()
  }
}

const SCENARIOS = {
  "column-widths": columnWidths,
  "sort-rows": sortRows,
  "control-colours": controlColours,
  "calm-pages": calmPages,
  "sky-around": skyAround,
  "early-play": earlyPlay,
  "late-ready": lateReady,
  "stage": stageStays,
  "sort-here": sortHere,
  "settings": settings,
  "words-in-time": wordsInTime,
  "own-lyrics": ownLyrics,
  "pronunciation": pronunciation,
  "translation": translation,
  "side-bar-mark": sideBarMark,
  "nothing-found": nothingFound,
  "search-finds": searchFinds,
  "song-menu": menuTargets,
  "small-helps": smallHelps,
  "edit-details": editDetails,
  "sound-picture": soundPicture,
  "right-click": rightClick,
  "panel-room": panelRoom,
  "scroll-lets-go": scrollLetsGo,
  "whole-list": wholeList,
  "shortcuts": shortcuts,
  "mix-header-still": mixHeaderStill,
  "long-list": longList,
  "first-scan": firstScan,
  "first-song": firstSong,
  "queue-beside": queueBeside,
  "mix": mix,
  "same-song-next-0": (ctx) => sameSongNext(ctx, 0),
  "same-song-next-3": (ctx) => sameSongNext(ctx, 3),
  "same-song-end-0": (ctx) => sameSongNaturalEnd(ctx, 0, "tone_24_96.flac"),
  "same-song-end-3": (ctx) => sameSongNaturalEnd(ctx, 3, "tone_31s.flac"),
  "same-song-sleep": sameSongSleep,
  "same-song-addon": sameSongAddon,
  "addon-bar": addonBar,
  "sleep-end-of-track": sleepEndOfTrack,
  "eq-volume": eqVolume,
  "listen-0": (ctx) => listenCount(ctx, 0),
  "listen-3": (ctx) => listenCount(ctx, 3),
  "listen-skip": listenSkip,
  "history-live": historyLive,
  "looking-back": lookingBack,
  "goes-with": goesWithPlaylist,
  "playlist-fade": playlistFade,
  "tidy-tags": tidyTags,
  "library-file": libraryFile,
  usability,
  "usability-looks": usabilityLooks,
  "queue-restore-250": queueRestore250,
  "queue-restore-place": queueRestorePlace,
  "trim-repeat-one": trimRepeatOne,
  "trim-editor": trimEditor,
  "song-page": songPage,
  "gapless-0": (ctx) => chain(ctx, 0, ["tone_16_44.flac", "tone.mp3", "tone.wav"]),
  "gapless-5": (ctx) => chain(ctx, 5, ["len_20s.flac", "tone_16_44.flac", "tone.mp3"]),
  "repeat-one-0": (ctx) => repeatOneSkip(ctx, 0, "tone_16_44.flac"),
  "repeat-one-3": (ctx) => repeatOneSkip(ctx, 3, "len_20s.flac"),
  "own-server": ownServer,
  "cloud-storage": cloudStorage,
  "assistants": assistants,
  "dialogs": dialogs,
  "folder-first": folderFirst,
  "start-window": startWindow,
  "playlist-to-playlist": playlistToPlaylist,
  "keep-offline": keepOffline,
  "waiting-rows": waitingRows,
  "move-in": moveIn,
  "dropdowns": dropdowns,
  "column-list": columnList,
  "own-keys": ownKeys,
  "slow-pages": slowPages,
  "drag-to-playlist": dragToPlaylist,
  "watched-folder": watchedFolder,
  "page-heads": pageHeads,
  "phone-touch": phoneTouch,
  "youtube": youTube,
  "brought-in": broughtIn,
  "keep-played": keepPlayed,
  "online-sound": onlineSound,
  "find-all": findAll,
  "late-start": lateStart,
}

/** Seconds on GitHub of those that take ten or more; any other counts as 5. Only the balance of the shards hangs on them. */
const SECONDS = {
  "own-server": 71, "late-start": 75, "same-song-end-3": 71, "playlist-to-playlist": 48, "listen-0": 40, "listen-3": 40,
  "same-song-next-3": 36, "panel-room": 35, "gapless-5": 35, "same-song-next-0": 33, "repeat-one-3": 25,
  "youtube": 50, "online-sound": 45, "brought-in": 25, "keep-played": 15, "find-all": 35, "cloud-storage": 23, "keep-offline": 21, "words-in-time": 20, "own-lyrics": 12, "gapless-0": 20, "whole-list": 19,
  "song-page": 18, "translation": 17, "sky-around": 17, "mix-header-still": 15, "edit-details": 14,
  "eq-volume": 13, "drag-to-playlist": 13, "usability": 13, "page-heads": 12, "song-menu": 12,
  "trim-repeat-one": 12, "dialogs": 11, "early-play": 11, "repeat-one-0": 10, "late-ready": 10,
  "slow-pages": 10, "column-widths": 10,
}

/** The scenarios of each shard, in their order above: the longest first, each into the shard with the least to do. */
function shards(parts) {
  const seconds = (name) => SECONDS[name] ?? 5
  const all = Object.keys(SCENARIOS)
  const made = Array.from({ length: parts }, () => ({ sum: 0, names: new Set() }))
  for (const name of [...all].sort((a, b) => seconds(b) - seconds(a))) {
    const least = made.reduce((a, b) => (b.sum < a.sum ? b : a))
    least.sum += seconds(name)
    least.names.add(name)
  }
  return made.map(({ names }) => all.filter((name) => names.has(name)))
}

const wanted = process.argv.slice(2)
const [, part, parts] = wanted[0]?.match(/^--shard=(\d+)\/(\d+)$/) ?? []
const names = parts ? shards(Number(parts))[part - 1] ?? []
  : wanted.length ? wanted : Object.keys(SCENARIOS)
if (!names.length) throw new Error(`no scenario in ${wanted[0]}`)
await scanAudio()
const lib = await songsByFile()
const { browser, page, plays } = await openApp()
try {
  for (const name of names) {
    if (!SCENARIOS[name]) throw new Error(`unknown scenario ${name}`)
    console.log(`\n## ${name}`)
    await SCENARIOS[name]({ page, lib, plays })
    await page.reload()
    await page.waitForFunction(() => window.__auroraTest !== undefined)
  }
} finally {
  await browser.close()
}
console.log(failures.length ? `\n${failures.length} FAILED` : "\nall passed")
process.exit(failures.length ? 1 : 0)
