/* Comments say what is true of the code beside them. Labels of a plan, numbers of pull requests and the history of a
   function mean nothing to who reads it later, and nobody mends them when the code changes: that belongs in the commit.
   `node scripts/comments.mjs` reads every tracked source file and names each such line. */
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

const RULES = [
  [/(?<!\bRFC \d+ .*)§\s?\d|\b(?:WD|AUR)-\d+\b|\bF\d+: |\b(?:Phase|Task) \d+(?:\.\d+)?\+?\b|\btask \d+\.\d+\b/, "a label of a plan that is not in this repository: say what the code guards against"],
  [/\b(?:PR|pull request|issue) #?\d+\b|(?<![\w&/])#\d{1,4}\b(?!\w)/i, "a pull request or issue: say what it was about, the number is in `git blame`"],
  [/\b(?:Python|FastAPI|Starlette|SQLAlchemy|Pydantic|hashlib)\b/, "the backend that is gone: say what the code does today"],
]

/** Files where Python is the subject: they read what Aurora 1.0 and before left behind, or run a listener's yt-dlp on a phone. */
const ABOUT_PYTHON = [
  "rust/core/src/db/migrations.rs",
  "rust/core/src/db/mod.rs",
  "rust/core/src/paths.rs",
  "rust/core/tests/upgrade_from_python.rs",
  "rust/server/src/routes/sources/mod.rs",
  "rust/server/src/routes/sources/python.rs",
  "rust/server/src/routes/sources/youtube.rs",
  "rust/server/src/routes/sources/yt_dlp.rs",
  "frontend/src-tauri/src/android.rs",
]

/** The comments of a source, as [line, text]. A `//` inside a string counts only after a space, so addresses do not. */
export function comments(source) {
  const found = []
  let block = false
  source.split("\n").forEach((line, i) => {
    let text = ""
    if (block) text = line
    else {
      const at = line.search(/(?:^|\s)\/\/|(?:^|\s|\{)\/\*/)
      if (at < 0) return
      text = line.slice(at)
      block = /^\W*\/\*/.test(text)
    }
    if (block && text.includes("*/")) {
      text = text.slice(0, text.indexOf("*/"))
      block = false
    }
    found.push([i + 1, text])
  })
  return found
}

export function problems(file, source) {
  const rules = ABOUT_PYTHON.includes(file) ? RULES.slice(0, -1) : RULES
  return comments(source).flatMap(([line, text]) =>
    rules.filter(([pattern]) => pattern.test(text)).map(([, why]) => `${file}:${line}: ${why}\n    ${text.trim()}`))
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const root = path.join(import.meta.dirname, "..")
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "*.rs", "*.ts", "*.tsx", "*.css", "*.mjs", "*.js"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((file) => file && !file.startsWith("frontend/public/") && !file.startsWith("scripts/"))
  const wrong = files.flatMap((file) => problems(file, readFileSync(path.join(root, file), "utf8")))
  if (wrong.length) {
    console.error(wrong.join("\n"))
    process.exit(1)
  }
  console.log(`${files.length} files: their comments speak of the code as it is`)
}
