import { changesLibrary, libraryChanged } from "@/mix/stale"

/** Globals injected by the Tauri initialization script. */
type AuroraWindow = Window & { __AURORA_BASE_URL__?: string; __AURORA_TOKEN__?: string }

export function getBaseUrl(): string {
  if (typeof window !== "undefined" && (window as AuroraWindow).__AURORA_BASE_URL__) {
    return (window as AuroraWindow).__AURORA_BASE_URL__ as string
  }
  if (import.meta.env.VITE_API_BASE_URL) {
    return import.meta.env.VITE_API_BASE_URL as string
  }
  return "http://localhost:8001"
}

/** Evaluate the API base at call time (NOT module-level const).
 *  This ensures the Tauri initialization script has run before the first request
 *  even if WebView2 module-load timing differs from Linux/macOS. */
function getBaseApiUrl(): string {
  return `${getBaseUrl()}/api`
}

export { getBaseApiUrl as BASE_URL }

/** Get the sidecar auth token injected by Tauri, or undefined in dev mode. */
export function getAuroraToken(): string | undefined {
  if (typeof window !== "undefined" && (window as AuroraWindow).__AURORA_TOKEN__) {
    return (window as AuroraWindow).__AURORA_TOKEN__ as string
  }
  return undefined
}

/** Append ?token= query param to a URL (for media/resource GETs). */
export function withToken(url: string): string {
  const token = getAuroraToken()
  if (!token) return url
  const sep = url.includes("?") ? "&" : "?"
  return `${url}${sep}token=${token}`
}

/** Build auth headers for fetch requests. */
function authHeaders(): Record<string, string> {
  const token = getAuroraToken()
  if (token) return { "X-Aurora-Token": token }
  return {}
}

/** One request to Aurora's server, with the key it asks for. `api` below reads the answer too. */
export const askServer = (path: string, init: RequestInit = {}): Promise<Response> =>
  fetch(`${getBaseApiUrl()}${path}`, { ...init, headers: { ...authHeaders(), ...(init.headers as Record<string, string>) } })

export class ApiError extends Error {
  status: number
  /** what else the answer held: a stable `code`, or the `data` behind a refusal */
  body: { code?: string; data?: unknown }
  constructor(message: string, status: number, body: ApiError["body"] = {}) {
    super(message)
    this.status = status
    this.body = body
    this.name = "ApiError"
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  let res: Response
  try {
    res = await askServer(path, { ...options, headers: { "Content-Type": "application/json", ...(options.headers as Record<string, string>) } })
  } catch {
    throw new ApiError("Cannot reach server — check that the backend is running", 0)
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: "Unknown error" }))
    throw new ApiError(err.detail || res.statusText, res.status, err)
  }
  if (changesLibrary(options.method ?? "GET", path)) libraryChanged()
  return res.json()
}

// Multipart upload — lets the browser set Content-Type with the boundary
async function uploadRequest<T>(path: string, formData: FormData): Promise<T> {
  let res: Response
  try {
    res = await askServer(path, { method: "PUT", body: formData })
  } catch {
    throw new ApiError("Cannot reach server — check that the backend is running", 0)
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: "Unknown error" }))
    throw new ApiError(err.detail || res.statusText, res.status)
  }
  return res.json()
}

// POST multipart upload — for file imports (the existing upload helper uses PUT)
async function postUploadRequest<T>(path: string, formData: FormData): Promise<T> {
  let res: Response
  try {
    res = await askServer(path, { method: "POST", body: formData })
  } catch {
    throw new ApiError("Cannot reach server — check that the backend is running", 0)
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: "Unknown error" }))
    throw new ApiError(err.detail || res.statusText, res.status)
  }
  if (changesLibrary("POST", path)) libraryChanged()
  return res.json()
}

/** Convert a data-URL to a Blob without fetch() (avoids CSP connect-src restriction in Tauri). */
export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(",")
  const meta = dataUrl.slice(0, comma); // e.g. "data:image/png;base64"
  const raw = dataUrl.slice(comma + 1);
  const mime = meta.match(/:(.*?);/)?.[1] || "application/octet-stream";
  const binary = atob(raw);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body: unknown) => request<T>(path, { method: "POST", body: JSON.stringify(body) }),
  put: <T>(path: string, body: unknown) => request<T>(path, { method: "PUT", body: JSON.stringify(body) }),
  patch: <T>(path: string, body: unknown) => request<T>(path, { method: "PATCH", body: JSON.stringify(body) }),
  delete: <T>(path: string) => request<T>(path, { method: "DELETE" }),
  upload: <T>(path: string, formData: FormData) => uploadRequest<T>(path, formData),
  postUpload: <T>(path: string, formData: FormData) => postUploadRequest<T>(path, formData),
}