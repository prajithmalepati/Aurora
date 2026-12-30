#!/usr/bin/env node
// Puts Python into the phone app, for the yt-dlp file a listener may choose there: python.org's own build, without what
// no program needs there, and a small program that starts it. An app built without it offers no YouTube.
//
//   node scripts/android-python.mjs aarch64|x86_64 [folder of the libraries]
//
// Needs NDK_HOME, tar and a Python of the same version, which translates the library: a phone would take long for that.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

export const VERSION = "3.14.11"
const SHORT = VERSION.split(".").slice(0, 2).join(".")
/** Of python-<version>-<machine>-linux-android.tar.gz, with the name Android has for the machine. */
const BUILDS = {
  aarch64: { sum: "7d4ee7897a964d7045a4f0938d19491583a5e747165d69ad25dfa038189e8ab4", android: "arm64-v8a" },
  x86_64: { sum: "01b813a6500a0408a5294883dec293ccd8aff1c8a906e4701aa097176c4b0cd0", android: "x86_64" },
}
/** Of its library: tests, windows, tools for building, the database, which only reads the cookies of browsers, and kinds of
    packing no answer comes in. What stays has its licence in scripts/licences/python.txt. */
const LEFT_OUT = /^(test|idlelib|ensurepip|tkinter|turtledemo|turtle\.py|pydoc_data|_pyrepl|config-.*|sqlite3|lib-dynload\/(_test|_sqlite3|_bz2|_lzma|_zstd|_decimal|xx|_ctypes_test|_remote_debugging).*|.*\/__pycache__|__pycache__)$/
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

async function main([machine, into]) {
  const build = BUILDS[machine]
  if (!build) throw new Error(`usage: android-python.mjs ${Object.keys(BUILDS).join("|")} [folder]`)
  const libraries = path.resolve(into ?? path.join(ROOT, "frontend/src-tauri/plugins/aurora-mobile/android/src/main/jniLibs"), build.android)
  const work = mkdtempSync(path.join(tmpdir(), "aurora-python-"))
  const run = (program, args, options = {}) => execFileSync(program, args, { stdio: "inherit", cwd: work, ...options })

  try {
    const name = `python-${VERSION}-${machine}-linux-android.tar.gz`
    const answer = await fetch(`https://www.python.org/ftp/python/${VERSION}/${name}`)
    if (!answer.ok) throw new Error(`${name}: ${answer.status}`)
    const packed = Buffer.from(await answer.arrayBuffer())
    const sum = createHash("sha256").update(packed).digest("hex")
    if (sum !== build.sum) throw new Error(`${name} is not the file it was: ${sum}`)
    writeFileSync(path.join(work, name), packed)
    run("tar", ["-xzf", name, "./prefix"])
    const prefix = path.join(work, "prefix")

    rmSync(libraries, { recursive: true, force: true })
    mkdirSync(libraries, { recursive: true })
    for (const library of [`libpython${SHORT}.so`, "libcrypto_python.so", "libssl_python.so"]) cpSync(path.join(prefix, "lib", library), path.join(libraries, library))

    // the library, translated, as one file with the name of one: Android unpacks no others
    const library = path.join(prefix, "lib", `python${SHORT}`)
    const home = path.join(work, "home")
    cpSync(library, path.join(home, "lib", `python${SHORT}`), {
      recursive: true,
      filter: (file) => !LEFT_OUT.test(path.relative(library, file).replaceAll("\\", "/")),
    })
    // only the translation, in place of what it was made from: half the size
    run(`python${SHORT}`, ["-m", "compileall", "-q", "-b", "-j", "0", "--invalidation-mode", "unchecked-hash", "-s", home, home])
    for (const file of readdirSync(home, { recursive: true })) if (file.endsWith(".py")) rmSync(path.join(home, file))
    run(`python${SHORT}`, ["-m", "zipfile", "-c", path.join(libraries, "libaurora_python_library.so"), "lib"], { cwd: home })

    const tools = path.join(process.env.NDK_HOME, "toolchains/llvm/prebuilt")
    const clang = path.join(tools, readdirSync(tools)[0], "bin", `${machine}-linux-android26-clang`)
    run(clang, [
      "-O2", "-Wall", "-Werror", "-fPIE", "-pie", "-s", "-Wl,-z,max-page-size=16384", "-I", path.join(prefix, "include", `python${SHORT}`),
      path.join(ROOT, "frontend/src-tauri/python/starter.c"), "-L", libraries, `-lpython${SHORT}`, "-o", path.join(libraries, "libaurora_python.so"),
    ])
    for (const file of readdirSync(libraries)) console.log(`${build.android}/${file} ${statSync(path.join(libraries, file)).size}`)
  } finally {
    if (existsSync(work)) rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
