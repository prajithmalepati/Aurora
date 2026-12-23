import { getBaseUrl, withToken } from "@/lib/api"

/** Remote (addon) artwork goes through the sidecar's artwork proxy: the
 *  desktop app's CSP only allows images from the sidecar origin, and the proxy
 *  applies the SSRF guard and an image-only content check. `addonId` names the
 *  addon that supplied the URL: a local addon may only serve its own artwork. */
export function remoteArtworkSrc(url: string | null | undefined, addonId?: string): string | undefined {
  const proxy = artworkProxyUrl(url, addonId)
  return proxy && withToken(proxy)
}

/** The proxy URL without a token, for callers that send it as a header. */
export function artworkProxyUrl(url: string | null | undefined, addonId?: string): string | undefined {
  if (!url || !/^https?:\/\//i.test(url)) return undefined
  const addon = addonId ? `&addon=${encodeURIComponent(addonId)}` : ""
  return `${getBaseUrl()}/api/addons/artwork?url=${encodeURIComponent(url)}${addon}`
}

/** The addon id in a song's `source` ("addon:<id>"), if it came from one. */
export function addonIdOf(source: string | null | undefined): string | undefined {
  return source?.startsWith("addon:") ? source.slice("addon:".length) : undefined
}
