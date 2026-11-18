import { getBaseUrl, withToken } from "@/lib/api"

/** Remote (addon) artwork goes through the sidecar's artwork proxy: the
 *  desktop app's CSP only allows images from the sidecar origin, and the proxy
 *  applies the SSRF guard and an image-only content check. */
export function remoteArtworkSrc(url: string | null | undefined): string | undefined {
  if (!url || !/^https?:\/\//i.test(url)) return undefined
  return withToken(`${getBaseUrl()}/api/addons/artwork?url=${encodeURIComponent(url)}`)
}
