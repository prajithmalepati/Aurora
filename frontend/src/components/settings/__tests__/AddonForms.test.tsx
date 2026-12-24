import { beforeAll, describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import type { Addon } from "@/types"

beforeAll(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} })
  vi.stubGlobal("window", globalThis)
})

const addon = { id: "a", name: "Shelf", version: "1", base_url: "http://192.168.1.20", enabled: true, fail_count: 0, last_ok_at: null } satisfies Addon

describe("add-ons in Settings", () => {
  it("ask before one at home is let in", async () => {
    const { HomeAsk } = await import("../AddonForms")
    const html = renderToStaticMarkup(<HomeAsk address="192.168.1.20" busy={false} onYes={() => {}} onNo={() => {}} />)
    expect(html).toContain("This add-on is at 192.168.1.20, on your home network. Aurora will reach nothing else there for it.")
    expect(html).toContain("Yes, add it")
    expect(html).toContain("Cancel")
  })

  it("offer a key, and to remove one that is kept", async () => {
    const { AddonKeyForm } = await import("../AddonForms")
    expect(renderToStaticMarkup(<AddonKeyForm addon={addon} />)).toContain("Key for this add-on")
    expect(renderToStaticMarkup(<AddonKeyForm addon={addon} />)).not.toContain("Remove the key")
    expect(renderToStaticMarkup(<AddonKeyForm addon={{ ...addon, has_key: true }} />)).toContain("Remove the key")
  })
})
