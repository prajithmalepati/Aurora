// cost.mjs <apk> <songs> <out>: what Aurora does in the dark. For ten minutes each, playing with the screen off and
// paused out of sight, how often every thread of ours got the processor, and what Android's own battery count says.
import { writeFileSync } from "node:fs"
import { APP, adb, click, connect, into, key, log, page, sh, shot, sleep, socket, tapSystem, until } from "./lib.mjs"

const [apk, songsDir, dir] = process.argv.slice(2)
into(dir)
const MINUTES = 10

/** Ours: the app, the server it starts, and the page's own process. */
function threads() {
  const found = new Map()
  const script = `for p in /proc/[0-9]*; do c=$(tr '\\0' ' ' < $p/cmdline 2>/dev/null); case "$c" in *${APP}*|*webview:sandboxed*) for t in $p/task/*; do echo "\${p#/proc/}|\${t##*/}|\${c%% *}|$(cat $t/comm)|$(cat $t/schedstat)"; done; echo "stat|\${p#/proc/}|\${c%% *}|$(cat $p/stat)";; esac; done 2>/dev/null`
  writeFileSync(`${dir}/threads.sh`, script)
  adb("push", `${dir}/threads.sh`, "/data/local/tmp/threads.sh")
  const cpu = new Map()
  for (const line of sh("sh /data/local/tmp/threads.sh").split("\n")) {
    const f = line.split("|")
    if (f[0] === "stat") {
      // utime and stime, in hundredths of a second, after the name in brackets
      const after = f[3].slice(f[3].lastIndexOf(")") + 2).split(" ")
      cpu.set(f[1], { name: f[2], ticks: +after[11] + +after[12] })
    } else if (f.length === 5) {
      const [ran, , times] = f[4].trim().split(" ").map(Number)
      found.set(`${f[0]}/${f[1]}`, { pid: f[0], process: f[2], thread: f[3], ran, times })
    }
  }
  return { found, cpu }
}
const short = (name) => name.replace(APP, "app").replace(/.*\/lib\//, "").replace("com.google.android.webview:sandboxed_process", "page").replace(/:org\.chromium.*/, "")

async function measure(what) {
  sh("dumpsys batterystats --reset")
  sh("dumpsys battery unplug")
  await sleep(30)
  const before = threads()
  log(`${what}: ${MINUTES} minutes from here`)
  await sleep(MINUTES * 60)
  const after = threads()
  const stats = sh(`dumpsys batterystats --charged ${APP}`)
  writeFileSync(`${dir}/batterystats-${what}.txt`, stats)
  sh("dumpsys battery reset")
  const rows = []
  for (const [id, now] of after.found) {
    const was = before.found.get(id) ?? { ran: 0, times: 0 }
    rows.push({ ...now, ran: now.ran - was.ran, times: now.times - was.times })
  }
  const per = new Map()
  for (const r of rows) {
    const p = per.get(r.pid) ?? { process: short(r.process), times: 0, ms: 0 }
    p.times += r.times
    p.ms += r.ran / 1e6
    per.set(r.pid, p)
  }
  let all = 0
  for (const [pid, p] of per) {
    all += p.times
    const ticks = (after.cpu.get(pid)?.ticks ?? 0) - (before.cpu.get(pid)?.ticks ?? 0)
    log(`${what} | ${p.process} | ran ${p.times} times, ${p.ms.toFixed(0)} ms (stat ${ticks * 10} ms)`)
  }
  log(`${what} | TOTAL ran ${all} times in ${MINUTES} minutes`)
  for (const r of rows.filter((r) => r.times > 0).sort((a, b) => b.times - a.times).slice(0, 30))
    log(`${what} |   ${short(r.process)} / ${r.thread}: ${r.times} times, ${(r.ran / 1e6).toFixed(0)} ms`)
  for (const line of stats.split("\n").filter((l) => /Total cpu time|Proc |Wake lock|wakeup|Foreground service|CPU: /i.test(l)).slice(0, 60)) log(`${what} | battery: ${line.trim()}`)
  return { all, page: rows.filter((r) => r.thread === "CrRendererMain").reduce((n, r) => n + r.times, 0) }
}

try {
  log("root:", adb("root"))
  await sleep(5)
  log("install:", adb("install", "-r", apk))
  log("push:", adb("push", `${songsDir}/.`, "/sdcard/Music/"))
  sh("content call --uri content://media --method scan_volume --arg external_primary")
  sh("locksettings set-disabled false")
  sh("cmd media_session volume --stream 3 --set 15")
  sh(`am start -W -n ${APP}/.MainActivity`)
  await connect()
  await until("window", `return !!window.__auroraAndroid && !!document.querySelector(".first-sleeve, main")`)
  await sleep(4)
  await click(".first-sleeve")
  await sleep(3)
  for (let i = 0; i < 3; i++) {
    if (await tapSystem(["permission_allow_button", "permission_allow_all_button"])) log("allowed a permission")
    await sleep(2)
  }
  if (await until("scan dialog", `return !!document.querySelector('[role=dialog] button[type=submit]:not([disabled])')`, 20)) await click("[role=dialog] button[type=submit]")
  const songs = await until("five songs", `const r = await fetch(window.__AURORA_BASE_URL__ + "/api/songs", { headers: { "X-Aurora-Token": window.__AURORA_TOKEN__ } }); const d = (await r.json()).data; return d?.length >= 5 && d`)
  if (!songs) throw new Error("no songs")
  await sleep(8)
  await page(`const songs = ${JSON.stringify(songs)}; const P = window.__auroraAndroid.player; P.setState({ repeatMode: "all" }); P.getState().playSong(songs[0], songs); return true`)
  await sleep(10)
  // the debugger itself would keep the page busy
  socket.close()
  const sounding = () => sh("dumpsys audio").split("\n").some((l) => l.includes("AudioPlaybackConfiguration") && l.includes(`u/pid:${sh(`dumpsys package ${APP}`).match(/(?:userId|appId)=(\d+)/)?.[1]}/`) && l.includes("state:started"))
  key("KEYCODE_SLEEP")
  log("playing, screen off; sounding:", sounding())
  const playing = await measure("playing")
  const stillPlaying = sounding()
  sh("cmd media_session dispatch pause")
  await sleep(5)
  key("KEYCODE_WAKEUP")
  sh("wm dismiss-keyguard")
  await sleep(3)
  key("KEYCODE_HOME")
  await sleep(3)
  key("KEYCODE_SLEEP")
  log("paused, out of sight; sounding:", sounding())
  const paused = await measure("paused")
  log("SUMMARY playing", playing.all, `(page ${playing.page})`, "paused", paused.all, `(page ${paused.page})`, "| sounded at the end of the playing time:", stillPlaying)
  // the songs change eight times in ten minutes: a page that runs every second is being woken by a clock
  for (const [what, ran] of [["playing", playing.page], ["paused", paused.page]]) {
    const good = ran < 400
    log(good ? "  ok  " : "  FAIL", `${what}: the sleeping page ran ${ran} times`)
    if (!good) process.exitCode = 1
  }
  if (!stillPlaying) {
    log("  FAIL the music was not playing at the end of the first ten minutes")
    process.exitCode = 1
  }
  shot("end")
} catch (e) {
  log("DRIVER FAILED:", e.stack)
  shot("failed")
  process.exitCode = 1
}
process.exit(process.exitCode ?? 0)
