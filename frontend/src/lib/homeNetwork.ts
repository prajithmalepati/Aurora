/* Whether an address stays at home. Anything not known to is taken for the internet. */

const HOME_V4 = [/^127\./, /^10\./, /^192\.168\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./]

export function atHome(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "")
  if (name.includes(":")) return name === "::1" || /^f[cd][0-9a-f]{2}:|^fe[89ab][0-9a-f]:/.test(name)
  if (/^\d+\.\d+\.\d+\.\d+$/.test(name)) return HOME_V4.some((range) => range.test(name))
  return !name.includes(".") || /\.(local|lan|home|internal|home\.arpa|localhost|localdomain)$/.test(name)
}

/** A sign-in sent to this address can be read on the way. */
export function travelsUnprotected(address: string): boolean {
  try {
    const { protocol, hostname } = new URL(address.trim())
    return protocol === "http:" && !atHome(hostname)
  } catch {
    return false
  }
}
