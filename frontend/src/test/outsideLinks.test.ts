// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vitest"
import { OUTSIDE } from "@/lib/outside"

const root = join(import.meta.dirname, "..")

interface Capability {
  permissions: (string | { identifier: string; allow: { url: string }[] })[]
}

/** As the app does it: a star stands for anything. */
const fits = (pattern: string, url: string) =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`).test(url)

it.each(["default", "android"])("the app may open every page it links to: %s", (name) => {
  const { permissions } = JSON.parse(readFileSync(join(root, `../src-tauri/capabilities/${name}.json`), "utf8")) as Capability
  const allowed = permissions.flatMap((p) => (typeof p === "object" && p.identifier === "opener:allow-open-url" ? p.allow.map((a) => a.url) : []))
  // the link is asked for as the browser writes it
  const shut = Object.values(OUTSIDE).filter((url) => !allowed.some((pattern) => fits(pattern, new URL(url).href)))
  expect(shut, "add them to src-tauri/capabilities").toEqual([])
})

it("every link to a page outside is an OutLink, so that its address is in the list", () => {
  const others = readdirSync(root, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".tsx") && !file.includes("__tests__") && file !== "components/ui/OutLink.tsx")
    .filter((file) => /target=.{0,2}_blank/.test(readFileSync(join(root, file), "utf8")))
  expect(others, "use components/ui/OutLink").toEqual([])
})
