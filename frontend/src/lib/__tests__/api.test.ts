import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import {
  getBaseUrl,
  getAuroraToken,
  withToken,
  ApiError,
  dataUrlToBlob,
  BASE_URL,
  api,
} from "@/lib/api"
import { libraryVersion } from "@/mix/stale"

// ─── helpers ─────────────────────────────────────────────────────────────────

/** Clear the global window-injected values between tests. */
// Node environment has no window: stub a plain object as the Tauri-injected globals.
type Injected = { __AURORA_BASE_URL__?: string; __AURORA_TOKEN__?: string }
const win: Injected = {}
vi.stubGlobal("window", win)

function clearWindowGlobals() {
  delete win.__AURORA_BASE_URL__
  delete win.__AURORA_TOKEN__
  vi.unstubAllEnvs()
}

/** Stub global fetch to return a specific Response. */
function stubFetch(response: Response | Error) {
  if (response instanceof Error) {
    return vi.spyOn(globalThis, "fetch").mockRejectedValue(response)
  }
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(response)
}

/** Create a Response with optional JSON body. */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function textResponse(status: number, statusText: string): Response {
  return new Response(null, { status, statusText })
}

// ─── getBaseUrl ──────────────────────────────────────────────────────────────

describe("getBaseUrl", () => {
  beforeEach(clearWindowGlobals)
  afterEach(clearWindowGlobals)

  it("returns window.__AURORA_BASE_URL__ when set", () => {
    ;win.__AURORA_BASE_URL__ = "http://custom:1234"
    expect(getBaseUrl()).toBe("http://custom:1234")
  })

  it("returns default http://localhost:8001 when no overrides", () => {
    vi.stubEnv("VITE_API_BASE_URL", "")
    expect(getBaseUrl()).toBe("http://localhost:8001")
  })

  it("falls back to VITE_API_BASE_URL when no window global", () => {
    vi.stubEnv("VITE_API_BASE_URL", "http://env-host:9")
    expect(getBaseUrl()).toBe("http://env-host:9")
  })

  it("window global wins over VITE_API_BASE_URL", () => {
    vi.stubEnv("VITE_API_BASE_URL", "http://env-host:9")
    win.__AURORA_BASE_URL__ = "http://custom:1234"
    expect(getBaseUrl()).toBe("http://custom:1234")
  })
})

// ─── getAuroraToken ──────────────────────────────────────────────────────────

describe("getAuroraToken", () => {
  beforeEach(clearWindowGlobals)
  afterEach(clearWindowGlobals)

  it("returns undefined when no token is set", () => {
    expect(getAuroraToken()).toBeUndefined()
  })

  it("returns window.__AURORA_TOKEN__ when set", () => {
    ;win.__AURORA_TOKEN__ = "secret-abc"
    expect(getAuroraToken()).toBe("secret-abc")
  })
})

// ─── withToken ───────────────────────────────────────────────────────────────

describe("withToken", () => {
  beforeEach(clearWindowGlobals)
  afterEach(clearWindowGlobals)

  it("returns URL unchanged when no token", () => {
    expect(withToken("/api/songs")).toBe("/api/songs")
  })

  it("appends ?token= to URL without query string", () => {
    ;win.__AURORA_TOKEN__ = "tok123"
    expect(withToken("/api/songs")).toBe("/api/songs?token=tok123")
  })

  it("appends &token= to URL with existing query string", () => {
    ;win.__AURORA_TOKEN__ = "tok123"
    expect(withToken("/api/songs?limit=10")).toBe("/api/songs?limit=10&token=tok123")
  })
})

// ─── BASE_URL ───────────────────────────────────────────────────────────────

describe("BASE_URL", () => {
  beforeEach(clearWindowGlobals)
  afterEach(clearWindowGlobals)

  it("is getBaseUrl() + /api", () => {
    expect(BASE_URL()).toBe(getBaseUrl() + "/api")
  })

  it("is evaluated at call time, not import time", () => {
    win.__AURORA_BASE_URL__ = "http://late:1"
    expect(BASE_URL()).toBe("http://late:1/api")
  })
})

// ─── ApiError ────────────────────────────────────────────────────────────────

describe("ApiError", () => {
  it("stores message and status", () => {
    const err = new ApiError("Not Found", 404)
    expect(err.message).toBe("Not Found")
    expect(err.status).toBe(404)
    expect(err.name).toBe("ApiError")
  })

  it("is an instance of Error", () => {
    const err = new ApiError("fail", 500)
    expect(err).toBeInstanceOf(Error)
    expect(err).toBeInstanceOf(ApiError)
  })
})

// ─── dataUrlToBlob ───────────────────────────────────────────────────────────

describe("dataUrlToBlob", () => {
  it("converts a base64 data-URL to a Blob with correct mime type", () => {
    // "data:image/png;base64,iVBORw0KGgo="  (tiny PNG)
    const dataUrl = "data:image/png;base64,iVBORw0KGgo="
    const blob = dataUrlToBlob(dataUrl)
    expect(blob).toBeInstanceOf(Blob)
    expect(blob.type).toBe("image/png")
    expect(blob.size).toBeGreaterThan(0)
  })

  it("defaults to application/octet-stream when mime is missing", () => {
    // Construct a data URL without the usual mime pattern
    const dataUrl = "data:;base64,SGVsbG8=" // "Hello"
    const blob = dataUrlToBlob(dataUrl)
    expect(blob.type).toBe("application/octet-stream")
    expect(blob.size).toBe(5) // "Hello"
  })
})

// ─── request() via api.get (covers authHeaders path) ─────────────────────────

describe("api GET requests", () => {
  beforeEach(clearWindowGlobals)
  afterEach(() => {
    clearWindowGlobals()
    vi.restoreAllMocks()
  })

  it("sends GET with correct URL and JSON content-type", async () => {
    const spy = stubFetch(jsonResponse({ ok: true }))
    const result = await api.get<{ ok: boolean }>("/songs")

    expect(spy).toHaveBeenCalledOnce()
    const [url, opts] = spy.mock.calls[0]
    expect(url).toContain("/api/songs")
    expect((opts?.headers as Record<string, string>)["Content-Type"]).toBe("application/json")
    expect(result).toEqual({ ok: true })
  })

  it("includes X-Aurora-Token header when token is set", async () => {
    ;win.__AURORA_TOKEN__ = "my-token"
    const spy = stubFetch(jsonResponse({ ok: true }))

    await api.get("/songs")
    const [, opts] = spy.mock.calls[0]
    expect((opts?.headers as Record<string, string>)["X-Aurora-Token"]).toBe("my-token")
  })

  it("does NOT include X-Aurora-Token header when no token", async () => {
    const spy = stubFetch(jsonResponse({ ok: true }))

    await api.get("/songs")
    const [, opts] = spy.mock.calls[0]
    expect((opts?.headers as Record<string, string>)["X-Aurora-Token"]).toBeUndefined()
  })
})

// ─── error handling ──────────────────────────────────────────────────────────

describe("api error handling", () => {
  afterEach(() => {
    clearWindowGlobals()
    vi.restoreAllMocks()
  })

  it("throws ApiError with server detail on non-ok response", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
    fetchSpy.mockResolvedValueOnce(jsonResponse({ detail: "Song not found" }, 404))

    try {
      await api.get("/songs/999")
      expect.unreachable("should have thrown")
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError)
      expect((e as ApiError).message).toBe("Song not found")
      expect((e as ApiError).status).toBe(404)
    }
  })

  it("falls back to statusText when body has no detail", async () => {
    stubFetch(textResponse(500, "Internal Server Error"))

    await expect(api.get("/songs")).rejects.toMatchObject({
      status: 500,
    })
  })

  it("falls back to 'Unknown error' when JSON body is unparseable", async () => {
    // Return a response whose body is not valid JSON
    const badBody = new Response("not json", {
      status: 422,
      headers: { "Content-Type": "text/plain" },
    })
    stubFetch(badBody)

    await expect(api.get("/songs")).rejects.toMatchObject({
      message: "Unknown error",
      status: 422,
    })
  })

  it("throws ApiError with status 0 on network failure", async () => {
    stubFetch(new TypeError("Failed to fetch"))

    await expect(api.get("/songs")).rejects.toMatchObject({
      status: 0,
      message: "Cannot reach server — check that the backend is running",
    })
  })
})

// ─── POST / PUT / PATCH / DELETE ─────────────────────────────────────────────

describe("api HTTP methods", () => {
  afterEach(() => {
    clearWindowGlobals()
    vi.restoreAllMocks()
  })

  it("POST sends JSON body and method", async () => {
    const spy = stubFetch(jsonResponse({ created: true }))

    await api.post("/songs", { title: "Test" })
    const [, opts] = spy.mock.calls[0]
    expect(opts?.method).toBe("POST")
    expect(opts?.body).toBe(JSON.stringify({ title: "Test" }))
  })

  it("PUT sends JSON body and method", async () => {
    const spy = stubFetch(jsonResponse({ updated: true }))

    await api.put("/songs/1", { title: "Updated" })
    const [, opts] = spy.mock.calls[0]
    expect(opts?.method).toBe("PUT")
    expect(opts?.body).toBe(JSON.stringify({ title: "Updated" }))
  })

  it("PATCH sends JSON body and method", async () => {
    const spy = stubFetch(jsonResponse({ patched: true }))

    await api.patch("/songs/1", { title: "Patched" })
    const [, opts] = spy.mock.calls[0]
    expect(opts?.method).toBe("PATCH")
    expect(opts?.body).toBe(JSON.stringify({ title: "Patched" }))
  })

  it("DELETE sends correct method", async () => {
    const spy = stubFetch(jsonResponse({ deleted: true }))

    await api.delete("/songs/1")
    const [, opts] = spy.mock.calls[0]
    expect(opts?.method).toBe("DELETE")
  })
})

// ─── upload (PUT multipart) ──────────────────────────────────────────────────

describe("api.upload", () => {
  beforeEach(clearWindowGlobals)
  afterEach(() => {
    clearWindowGlobals()
    vi.restoreAllMocks()
  })

  it("sends PUT with FormData body and auth headers (no Content-Type)", async () => {
    ;win.__AURORA_TOKEN__ = "tok"
    const spy = stubFetch(jsonResponse({ ok: true }))
    const fd = new FormData()
    fd.append("file", new Blob(["test"]))

    await api.upload("/upload", fd)
    const [url, opts] = spy.mock.calls[0]
    expect(url).toContain("/api/upload")
    expect(opts?.method).toBe("PUT")
    expect(opts?.body).toBe(fd)
    // Auth header present
    expect((opts?.headers as Record<string, string>)["X-Aurora-Token"]).toBe("tok")
    // No Content-Type — browser sets multipart boundary
    expect((opts?.headers as Record<string, string>)["Content-Type"]).toBeUndefined()
  })

  it("throws ApiError on network failure", async () => {
    stubFetch(new TypeError("Failed to fetch"))

    await expect(api.upload("/upload", new FormData())).rejects.toMatchObject({
      status: 0,
    })
  })
})

// ─── postUpload (POST multipart) ─────────────────────────────────────────────

describe("api.postUpload", () => {
  afterEach(() => {
    clearWindowGlobals()
    vi.restoreAllMocks()
  })

  it("sends POST with FormData body", async () => {
    const spy = stubFetch(jsonResponse({ ok: true }))
    const fd = new FormData()
    fd.append("file", new Blob(["data"]))

    await api.postUpload("/import", fd)
    const [, opts] = spy.mock.calls[0]
    expect(opts?.method).toBe("POST")
    expect(opts?.body).toBe(fd)
  })
})

describe("an uploaded list", () => {
  beforeEach(clearWindowGlobals)
  afterEach(() => vi.restoreAllMocks())

  it("makes the library index out of date, unless it is refused", async () => {
    const before = libraryVersion()
    stubFetch(jsonResponse({ detail: "not a list" }, 400))
    await expect(api.postUpload("/playlists/import", new FormData())).rejects.toThrow()
    expect(libraryVersion()).toBe(before)
    stubFetch(jsonResponse({ data: {} }))
    await api.postUpload("/playlists/import", new FormData())
    expect(libraryVersion()).toBe(before + 1)
  })
})
