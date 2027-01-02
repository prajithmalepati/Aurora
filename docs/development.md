# Development

## How it is built

| Part | What it is |
|---|---|
| `rust/core` | Scanner, SQLite database, query parser |
| `rust/server` | The local HTTP server behind the window (axum) |
| `rust/audio` | The native audio engine |
| `frontend/` | The window: React, TypeScript, Vite, Tailwind CSS, WebGL |
| `frontend/src-tauri` | The desktop app (Tauri 2). It starts the server on a free port on `127.0.0.1` with a random token and opens the window |

Every `/api` request must carry the token, as the `X-Aurora-Token` header or `?token=`. `/api/health` also answers without it, with `{"status":"ok"}` and nothing else.

## Run it

You need [Rust](https://rustup.rs), Node.js 22 or newer and, on Linux, the development packages of WebKitGTK 4.1 and ALSA.

```bash
# the server, with a library of its own
mkdir -p /tmp/aurora-dev
cd rust
AURORA_DATA_DIR=/tmp/aurora-dev AURORA_DB_PATH=/tmp/aurora-dev/aurora.db cargo run --release -p aurora_server

# the window, in a second terminal: http://localhost:5173
cd frontend
npm ci
npm run dev
```

Always point a development server at a scratch folder as above, so that it never opens your real library.

The server listens on `AURORA_PORT` (8001 if not set) and asks for a token only when `AURORA_TOKEN` is set. The window looks for it at the address the desktop app gives it, then `VITE_API_BASE_URL`, then `http://localhost:8001`.

The first build of the server downloads the Japanese dictionary (IPADIC), ready made, from lindera's releases on GitHub and checks its SHA-256; it becomes part of the program. If the address does not answer, the build stops: try again, or set `LINDERA_BUILD_DICTIONARY_FROM_SOURCE=1` to build it from the source on lindera.dev.

## Tests

```bash
cd rust
cargo test --workspace
cargo build -p aurora_core --bin filter_check   # once, the frontend tests use it
cargo build -p aurora_server --bins --examples  # with a stand-in for yt-dlp, for the browser checks

cd ../frontend
npm test
npm run lint
npm run unused
node ../scripts/comments.mjs
e2e/run.sh ../rust/target/debug/aurora_server
```

`filter_check '<query>'` tells whether the real parser accepts a query; the frontend tests check every query the window can build against it.

`e2e/run.sh` drives a real browser against a server with scratch data, and needs ffmpeg. Names after the server run only those checks: `e2e/run.sh <server> gapless-0 repeat-one-3`. `npm run test:e2e` runs the same checks against a server and window that are already running, and reads `AURORA_E2E_API` (`http://127.0.0.1:8011`), `AURORA_E2E_APP` (`http://localhost:5173`), `AURORA_E2E_TOKEN` and `AURORA_E2E_AUDIO`, a folder with audio files.

## What the checks hold

A rule here is a check that fails, not a sentence to remember. Its message says what to do instead. When the same mistake happens twice, it gets a check: first try to make it impossible with a type, then a lint rule, then a test.

| Rule | Held by |
|---|---|
| Layers: `lib`, `stores`, `mix`, `hooks` and `night` do not know the interface, `night` does not know the Mix, `types` needs nothing, `components/ui` knows no store | `no-restricted-imports` in `frontend/eslint.config.js` |
| Aurora's server is asked through `lib/api.ts`, which adds the key and the address | `aurora/one-door` |
| What the window keeps goes through `lib/storage.ts`, because storage can be full | `aurora/one-storage` |
| Only `howlerEngine.ts` knows Howler, the player knows `PlaybackEngine` | `@typescript-eslint/no-restricted-imports` |
| No new `useEffect`, unless it ties React to something outside | `aurora/no-new-effect`. Those that were there are counted in `eslint-suppressions.json`; after removing one run `npx eslint . --prune-suppressions` |
| A disabled rule is named and has a reason | `aurora/reason` |
| Data from outside is `unknown` until it is looked at, a promise is waited for or marked `void`, a `switch` answers every case | typescript-eslint with types |
| A column of the song list has a name, a width and a look | `COLUMNS` in `lib/columns.ts`: a column without a look does not compile |
| A CSS variable that is used is set | `src/test/cssVariables.test.ts` |
| The app may open every page it links to | `src/test/outsideLinks.test.ts`, and `components/ui/OutLink.tsx`, which takes only an address from `lib/outside.ts` |
| A request to the internet goes through the listener's proxy, one to this computer never does | `aurora_core::proxy`, and `own_server()` in the desktop app; clippy refuses every other client (`clippy.toml`) |
| A database is opened by `aurora_core::db`, which gives it Aurora's functions and settings | `clippy.toml` |
| No `unwrap` in running code, a reason for every `unsafe` and every silenced lint, nothing public that need not be | `[workspace.lints]` in `rust/Cargo.toml`, the same list in `frontend/src-tauri/Cargo.toml` |
| No file, export or package that nothing uses | `npm run unused` |
| Comments say what is true of the code, without labels of plans, numbers of pull requests or its history | `scripts/comments.mjs` |

## The web page

`frontend/site` is [the page](https://prajithmalepati.github.io/Aurora/). It runs the app's own scene (`src/night`), so it changes with the app. Its pictures and sounds are not in the source: they lie in `media/` on the branch `gh-pages`, beside the built page. With that branch checked out in a folder:

```sh
SITE_FILES=/path/to/that/folder npx vite --config vite.site.config.ts
```

`vite build` with the same setting writes it to `dist-site`. After a release, `site/release.ts` gets the new version.

## Installers

A `v*` tag builds and signs the Windows and Linux installers and the phone app. The workflow "Desktop Build" can also be started by hand for a test build.

The phone app is signed with a key of its own, which `scripts/android-key.sh` makes once: with another one no phone would take the update. A repository without the secrets `ANDROID_KEYSTORE` and `ANDROID_KEY_PASSWORD` releases the installers alone. What builds it, `.github/actions/android-apk`, is what the Android trial (branch `try/android`) builds and tries in an emulator.

The Windows installer's own pages are in `frontend/src-tauri/installer/look.nsh`, with their picture `scene.jpg`; `installer.nsi` beside them is a copy of Tauri's template with each change marked `AURORA`, and `installer-hooks.nsh` one folder up holds what else happens on install and removal. When the Tauri CLI is updated, take the template of the bundler version it uses (the build log names it; tag `tauri-bundler-v<version>` of tauri-apps/tauri), redo the marked changes, name the version in its head comment, and compare `pages/reinstall.nsh` with `AuroraDetect` and `PageLeaveReinstall`'s use in `look.nsh`.
