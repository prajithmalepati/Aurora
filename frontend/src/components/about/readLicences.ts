/** The list `scripts/notices.mjs` writes into the window before it is built. */
export async function readLicences(load: typeof fetch = fetch): Promise<string> {
  const response = await load("/THIRD-PARTY-LICENSES.txt")
  const text = await response.text()
  // a missing file is answered with the app's own page, and 200
  if (!response.ok || !text.startsWith("Aurora")) throw new Error("no licence list in this build")
  return text
}
