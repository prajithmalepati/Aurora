# Aurora

Aurora is a local-first music player for people with large libraries. It scans folders on your disk, keeps everything in a local SQLite database, and lets you organise music with your own tags and a boolean query language instead of fixed folders or genres. Nothing is uploaded; the app talks only to a server it starts on your own machine.

![All Songs view](screenshots/01-all-songs.png)

## Screenshots

| | |
|---|---|
| ![All Songs](screenshots/01-all-songs.png) | ![Mix Filter](screenshots/02-mix-filter.png) |
| ![Folders](screenshots/03-folders.png) | ![Playlist Detail](screenshots/04-playlist-detail.png) |
| ![Queue Panel](screenshots/05-queue-panel.png) | ![Settings](screenshots/06-settings.png) |

## Install

Download the installer from the [Releases](https://github.com/prajithmalepati/Aurora/releases) page.

- **Linux (Debian/Ubuntu):** `Aurora_<version>_amd64.deb`, then `sudo dpkg -i Aurora_<version>_amd64.deb`. Run `app` or pick Aurora from your launcher.
- **Windows:** `Aurora_<version>_x64-setup.exe`.
- **AppImage:** from the next release.
- **Arch Linux (AUR):** planned. The package files are in [`packaging/aur/`](packaging/aur/README.md) but are not published yet.

### Windows SmartScreen

The Windows installer is not signed with a code-signing certificate, so Windows SmartScreen shows "Windows protected your PC" and lists the publisher as unknown. To continue, click **More info**, then **Run anyway**.

## Using Aurora

1. Open Settings and add the folder that holds your music, then run a scan. Optionally enable auto-watch so new files are picked up automatically.
2. Tag songs (select several for bulk tagging), build playlists, and query your library from the Mix view.
3. Save any query as a smart playlist; it is re-evaluated every time you open it.
4. Build a query without typing: in the Mix view, `+ Filter` adds field conditions (play count, last played, date added, genre, year, and more) as chips you can include, exclude or remove. "Add starter smart playlists" creates Recently added, Never played, Most played and Forgotten favourites.

Other features: a History view of everything you have listened to, a sleep timer (in the queue panel), OS media keys and lock-screen controls, album view, folder browser, per-song trim points with a waveform editor, drag-to-reorder queue and playlists, `.m3u`/`.m3u8` playlist export and import, gapless playback, ReplayGain (track or album), and keyboard shortcuts (press `?` in the app for the full list).

## Query language

A query combines tag names and playlist names with operators. Matching is case-insensitive.

| Syntax | Meaning |
|---|---|
| `chill` | songs tagged `chill` (or in a playlist named `chill`) |
| `"deep house"` | quotes for names with spaces |
| `A AND B`, `A OR B`, `NOT A` | boolean operators; `&`, `\|`, `~` are shorthand |
| `( ... )` | grouping |

Field predicates take the form `field:value` and mix freely with tags:

| Field | Values |
|---|---|
| `played` | play count, with `>`, `>=`, `<`, `<=` or exact: `played:>5`, `played:0` |
| `last_played` | `never`, or relative age: `last_played:<30d` (within 30 days), `last_played:>1y` (longer ago). Units: `d`, `w`, `m`, `y` |
| `added` | relative age, same as `last_played`: `added:<2w` |
| `duration` | seconds: `duration:>300` |
| `format` | file format substring: `format:flac` |
| `artist`, `albumartist`, `album`, `title`, `genre` | case-insensitive substring: `artist:radiohead` |
| `year` | exact, comparison or inclusive range: `year:1990..1999` |
| `track`, `tagcount` | number; `tagcount:0` finds untagged songs |

Examples:

```
electronic AND (chill OR ambient) AND NOT live
"deep house" AND NOT "gym"
chill | ambient
played:>5 AND NOT "gym"
last_played:never AND added:<30d
last_played:>1y
duration:>300 AND format:flac
artist:radiohead AND year:1990..1999
genre:jazz AND (year:>=2000 OR tagcount:0)
tagcount:0
```

The Mix view can also build field queries with chips.

### What counts as a play

A listen is recorded as a play when the track is at least 30 seconds long and you have listened to at least half of it or 4 minutes, whichever is less. For a playlist entry with trim points, half is measured against the trimmed span. Play count and last-played time feed the `played` and `last_played` predicates.

## Playback

**Crossfade** (Settings): off or on, 1 to 12 seconds, with one of four curves: `linear`, `equalpower` (default), `overlap`, `lagged`. Crossfade settings are stored in the app's local storage.

**Native audio engine (beta):** off by default. Turn it on in Settings, under Transitions & loudness. It plays FLAC and hi-res files that the built-in web engine cannot. It is available in the desktop app only.

**Lyrics:** the lyrics button in the player bar shows synced or plain lyrics from a `.lrc` file next to the audio file or from lyrics embedded in its tags. Online lookup through lrclib.net is off by default; when you turn it on (Settings → Online sources) Aurora sends the title, artist, album and duration of the song being looked up.

**Scrobbling:** connect ListenBrainz with your user token in Settings → Online sources. Aurora submits the title, artist, album and time of each song you finish listening to (see "What counts as a play"), queues them while offline, and retries later. Disconnecting deletes the token and anything still queued. Last.fm is supported in builds made with Last.fm API credentials.

## Architecture

- `rust/core` (`aurora_core`): scanner, SQLite database, filter parser and SQL generation, tag/metadata handling.
- `rust/server` (`aurora_server`): axum HTTP server exposing the `/api` routes.
- `frontend/`: React 19 + TypeScript + Vite UI (Tailwind CSS 4, Zustand).
- `frontend/src-tauri`: Tauri 2 desktop shell. It starts `aurora_server` as a sidecar on a free port bound to `127.0.0.1`, with a random token, and injects the address and token into the window. All `/api` requests except `/api/health` must carry the token (`X-Aurora-Token` header or `?token=`).

Data lives in the Aurora data directory: `~/.local/share/Aurora` on Linux, `%LOCALAPPDATA%\Aurora\Aurora` on Windows. It holds `aurora.db`, album art and playlist images. Set `AURORA_DATA_DIR` to relocate it and `AURORA_DB_PATH` to point at a specific database file.

`backend/` is the retired Python implementation, kept as a reference only. It is not used by the app.

## Development

Requirements: a recent stable Rust toolchain, Node.js and npm. On Linux, the Tauri shell also needs the WebKitGTK 4.1 development packages.

Run the server and the UI in two terminals. Point the data directory at a scratch location so development does not touch your real library:

```bash
# terminal 1: Rust server on http://127.0.0.1:8001
mkdir -p /tmp/aurora-dev
cd rust
AURORA_DATA_DIR=/tmp/aurora-dev AURORA_DB_PATH=/tmp/aurora-dev/aurora.db \
  cargo run -p aurora_server

# terminal 2: UI on http://localhost:5173
cd frontend
npm ci
npm run dev
```

On Windows, `dev.ps1` opens both in separate PowerShell windows (set the same environment variables first).

The server listens on `AURORA_PORT` (default `8001`) and requires a token only if `AURORA_TOKEN` is set. The frontend picks its server address in this order: the address injected by the Tauri shell, `VITE_API_BASE_URL`, then `http://localhost:8001`.

To run the desktop shell instead: `cd frontend && npx tauri dev`.

### Tests

```bash
cd rust && cargo test --workspace
cd rust && cargo build -p aurora_core --bin filter_check   # needed once before the frontend tests
cd frontend && npx vitest run
cd frontend && npm run lint
cd frontend && npm run test:e2e
```

`filter_check '<query>'` exits 0 if the query parses and 1 if it does not. The frontend tests use it to confirm that queries built in the UI are accepted by the real parser.

`npm run test:e2e` drives a real browser against a running server and the dev UI. It reads `AURORA_E2E_API` (default `http://127.0.0.1:8011`), `AURORA_E2E_APP` (default `http://localhost:5173`), `AURORA_E2E_TOKEN` and `AURORA_E2E_AUDIO` (a folder of audio files); start the server with a scratch data directory as above.

## Keyboard shortcuts

| Key | Action |
|-----|--------|
| `Space` | Play / Pause |
| `→` / `N` | Next track |
| `←` / `P` | Previous track |
| `M` | Mute / Unmute |
| `L` | Toggle shuffle |
| `R` | Cycle repeat mode (off → all → one) |
| `S` | Toggle settings panel |
| `[` / `]` | Volume down / up 5% |
| `/`, `Ctrl+F` / `⌘F` | Focus filter search input |
| `1`–`9` | Switch to playlist 1–9 |
| `?` | Show keyboard shortcuts overlay |
| `Esc` | Close dialog / command palette, blur input |
| `Ctrl+K` / `⌘K` | Open command palette |

Shortcuts are disabled while typing in an input field (except `Esc`).

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
