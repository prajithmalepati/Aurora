// A release tag must be "v" + the version in all five files that name one.
// Usage: node scripts/tag-version.mjs [tag]; with no tag there is nothing to check.
import { readFileSync } from "node:fs"
import path from "node:path"

const read = (file) => readFileSync(path.join(import.meta.dirname, "..", file), "utf8")
const json = (file) => JSON.parse(read(file))

const tag = process.argv[2]
if (tag) {
  const lock = json("frontend/package-lock.json")
  const versions = [
    ["frontend/package.json", json("frontend/package.json").version],
    ["frontend/package-lock.json", lock.version],
    ["frontend/package-lock.json", lock.packages[""].version],
    ["frontend/src-tauri/Cargo.toml", read("frontend/src-tauri/Cargo.toml").match(/^version = "(.*)"/m)?.[1]],
    ["frontend/src-tauri/Cargo.lock", read("frontend/src-tauri/Cargo.lock").match(/^name = "app"\r?\nversion = "(.*)"/m)?.[1]],
    ["frontend/src-tauri/tauri.conf.json", json("frontend/src-tauri/tauri.conf.json").version],
  ]
  const wrong = new Set(versions.filter(([, v]) => `v${v}` !== tag).map(([file, v]) => `${file} has ${v}, the tag is ${tag}`))
  if (wrong.size) {
    console.error([...wrong].join("\n"))
    process.exit(1)
  }
}
