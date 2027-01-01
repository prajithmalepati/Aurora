/** The pages Aurora links to. What the app may open stands in src-tauri/capabilities: an address that is missing there
 *  does nothing when it is pressed. */
const AURORA = "https://github.com/prajithmalepati/Aurora"
const YT_DLP = "https://github.com/yt-dlp/yt-dlp"

export const OUTSIDE = {
  aurora: AURORA,
  problem: `${AURORA}/issues/new`,
  versions: `${AURORA}/releases`,
  ytDlp: YT_DLP,
  /** the file of the newest release that runs with Python: the browser fetches it, Aurora does not */
  ytDlpFile: `${YT_DLP}/releases/latest/download/yt-dlp`,
  deno: "https://deno.com/",
} as const

export type Outside = keyof typeof OUTSIDE
