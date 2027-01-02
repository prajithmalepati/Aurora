/* The files of the newest release. `node ../scripts/tag-version.mjs` knows nothing of this page: change the version here
   when a release is out, never before. */
const VERSION = "2.3.0"
const at = (file: string) => `https://github.com/prajithmalepati/Aurora/releases/download/v${VERSION}/${file}`

export const FILES = {
  windows: at(`Aurora_${VERSION}_x64-setup.exe`),
  deb: at(`Aurora_${VERSION}_amd64.deb`),
  appimage: at(`Aurora_${VERSION}_amd64.AppImage`),
  android: at(`Aurora_${VERSION}_arm64.apk`),
}

/** What the visitor has in front of them, as far as it says so. */
export function system(): "windows" | "linux" | "android" | null {
  const { userAgent } = navigator
  if (/Android/.test(userAgent)) return "android"
  if (/iPhone|iPad/.test(userAgent)) return null
  return /Windows/.test(userAgent) ? "windows" : /Linux|X11/.test(userAgent) ? "linux" : null
}
