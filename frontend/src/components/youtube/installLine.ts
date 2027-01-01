/** Where a terminal is, and the line that installs yt-dlp, as `navigator.platform` names the system. */
export function stepsFor(platform: string): { open: string; line: string } {
  if (/Win/.test(platform)) return { open: "Press the Windows key, type Terminal and press Enter.", line: "winget install yt-dlp.yt-dlp" }
  if (/Mac/.test(platform)) return { open: "Open Terminal. It is in Applications, Utilities.", line: "brew install yt-dlp" }
  // what distributions carry is often too old for YouTube; the place is one Aurora looks in
  return {
    open: "Open a terminal.",
    line: "curl -L --create-dirs -o ~/.local/bin/yt-dlp https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux && chmod +x ~/.local/bin/yt-dlp",
  }
}
