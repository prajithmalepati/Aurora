# Aurora Addon Protocol v1.0

Aurora's addon system enables streaming music from online sources alongside the local library.
Adopts the **EclipseMusic/BeatBoss-compatible** protocol with Aurora-specific extensions.

## Design Principles

- **Protocol client only.** Aurora ships zero scrapers and zero bundled addons. Its one source of its own, Audius for the page Discover, is part of the server and does not use this protocol over the network.
- **Source-neutral.** All examples use hypothetical CC-licensed catalogs.
- **Hybrid library.** Addon tracks become normal songs — taggable, filterable, playlistable.
- **Security first.** All outbound requests pass SSRF validation (see §7).

---

## 1. Manifest

Served at `<base_url>/manifest.json`. Aurora reads it once, when the add-on is added; to have a changed manifest read, remove the add-on and add it again.

### Required Fields

| Field         | Type       | Description |
|---------------|------------|-------------|
| `id`          | `string`   | Reverse-domain identifier (e.g. `org.example.musicsource`). Not empty, and without `/`, `?` or `#`: it becomes part of an address |
| `name`        | `string`   | Human-readable addon name |
| `version`     | `string`   | Semver version string |
| `resources`   | `string[]` | Supported endpoints: `"search"`, `"stream"`, `"lyrics"`. The field must be there; Aurora does not look at what it lists |

### Optional Fields

Of these Aurora only checks `types`: a manifest with any other type in it is refused.

| Field         | Type       | Description |
|---------------|------------|-------------|
| `description` | `string`   | Addon description |
| `icon`        | `string`   | URL to a square PNG/JPEG icon |
| `contentType` | `string`   | Primary content type: `"music"` (default), `"audiobook"`, `"podcast"` |
| `types`       | `string[]` | Content types. Valid: `"track"`, `"album"`, `"artist"`, `"playlist"`. Default: `["track"]` |

### Aurora Extension (`aurora` key)

Unknown top-level keys MUST be ignored by conforming players. Aurora uses the optional `aurora` key. Today it reads `rate_limit_rpm` and `stream_ttl_seconds` from it; the other two have no effect yet.

```json
{
  "aurora": {
    "min_app_version": "2.0.0",
    "capabilities": ["download", "waveform", "scrobble"],
    "rate_limit_rpm": 60,
    "stream_ttl_seconds": 3600
  }
}
```

| Field               | Type       | Default | Description |
|---------------------|------------|---------|-------------|
| `min_app_version`   | `string`   | —       | Minimum Aurora version required (not checked) |
| `capabilities`      | `string[]` | `[]`    | Extra capabilities beyond search/stream/lyrics (not used) |
| `rate_limit_rpm`    | `int`      | `60`    | Max requests per minute Aurora should send, at least 1 |
| `stream_ttl_seconds`| `int`      | `3600`  | How long a stream address is good when the add-on does not say so itself. 0 to 2592000 (30 days); a value outside counts as the nearest of the two |

### Example Manifest

```json
{
  "id": "org.cc.musiccatalog",
  "name": "CC Music Catalog",
  "version": "1.0.0",
  "description": "Creative Commons licensed music catalog",
  "icon": "https://example.com/icon.png",
  "contentType": "music",
  "resources": ["search", "stream", "lyrics"],
  "types": ["track", "album"],
  "aurora": {
    "rate_limit_rpm": 30,
    "stream_ttl_seconds": 1800
  }
}
```

---

## 2. Endpoints

All endpoints are relative to the addon's `base_url`. Aurora sends `GET` requests and expects a `2xx` status with JSON.

An answer is a JSON object with the fields shown below. The same object inside a `data` field, as in `{"data": {...}, "meta": {...}, "message": "ok"}`, is read just as well. Where the fields stand outside `data`, those count.

### 2.1 Search — `GET /search?q={query}&limit={n}`

Search for tracks, albums, artists, or playlists matching the query string.

Aurora asks while the listener types in the search of All Songs, from two characters on and after a pause of 0.4 seconds. It asks every add-on that is switched on, or only the one chosen as the source. With "Offline" or a music server chosen, it asks none.

**Parameters:**

| Param   | Type   | Required | Description |
|---------|--------|----------|-------------|
| `q`     | `string` | Yes    | Search query |
| `limit` | `int`    | Yes    | Max results per type. Aurora sends 20 |

**Response:**

```json
{
  "tracks": [
    {
      "id": "track_101",
      "title": "Song Title",
      "artist": "Artist Name",
      "album": "Album Name",
      "duration": 240,
      "artworkURL": "https://example.com/art.jpg",
      "streamURL": null,
      "format": "mp3",
      "isrc": "USRC12345678"
    }
  ],
  "albums": [
    {
      "id": "album_201",
      "name": "Album Name",
      "artist": "Artist Name",
      "image": "https://example.com/album-art.jpg",
      "year": "2024",
      "trackCount": 12
    }
  ],
  "artists": [
    {
      "id": "artist_301",
      "name": "Artist Name",
      "image": "https://example.com/artist.jpg"
    }
  ],
  "playlists": [
    {
      "id": "pl_1",
      "title": "Playlist Name",
      "description": "...",
      "artworkURL": "https://example.com/pl.jpg",
      "creator": "User",
      "trackCount": 50
    }
  ]
}
```

Aurora shows `tracks` only. The other three are optional and not shown yet. A field that should be a list and is none counts as an empty list.

**Fields per track object:**

| Field        | Type     | Required | Description |
|--------------|----------|----------|-------------|
| `id`         | `string` | Yes      | Addon-local track identifier. A number is taken too |
| `title`      | `string` | Yes      | Track title |
| `artist`     | `string` | Yes      | Primary artist name |
| `album`      | `string` | No       | Album name |
| `duration`   | `int`    | No       | Duration in seconds. Fractions are rounded |
| `artworkURL` | `string` | No       | Cover art URL. Aliases: `image`, `cover`, `albumCover` |
| `streamURL`  | `string` | No       | Direct stream URL (skips the `/stream` call when the track is added) |
| `format`     | `string` | No       | Audio format: `mp3`, `flac`, `aac`, `ogg` (not used) |
| `isrc`       | `string` | No       | International Standard Recording Code (not used) |

A track without an `id`, a `title` or an `artist` is left out. An optional field of another type than the one above counts as missing. Unknown fields are passed through to the client.

---

### 2.2 Stream — `GET /stream/{id}`

Resolve a track ID to a playable audio URL. Aurora asks when a track is added to the library, and when an added song is played whose address has run out. The ID is sent percent-encoded, as one part of the path.

**Path Parameters:**

| Param | Type     | Description |
|-------|----------|-------------|
| `id`  | `string` | Track identifier (from search results) |

**Response:**

```json
{
  "url": "https://cdn.example.com/track_101.mp3",
  "format": "mp3",
  "quality": "320kbps",
  "expiresAt": 1719500000
}
```

**Fields:**

| Field      | Type     | Required | Description |
|------------|----------|----------|-------------|
| `url`      | `string` | Yes      | Direct audio URL: `https`, or `http` for an add-on on this computer (see §7) |
| `format`   | `string` | No       | Audio format: `mp3`, `flac`, `aac`, `ogg` (not used) |
| `quality`  | `string` | No       | Human-readable quality label (not used) |
| `expiresAt`| `int`    | No       | Unix timestamp, in seconds, when the URL expires. Without one, or with one that is no such time (milliseconds, for example), `aurora.stream_ttl_seconds` from the manifest counts |

If a search result includes `streamURL`, the `/stream` call is skipped when the track is added, and that URL is good for `aurora.stream_ttl_seconds`. After that Aurora asks `/stream`.

---

### 2.3 Lyrics — `GET /lyrics?artist={}&title={}`

Fetch lyrics for a track. Aurora's own server passes this request on, but its window does not ask add-ons for lyrics yet.

**Parameters:**

| Param    | Type     | Required | Description |
|----------|----------|----------|-------------|
| `artist` | `string` | Yes      | Artist name |
| `title`  | `string` | Yes      | Track title |

**Response:**

```json
{
  "lyrics": "[00:10.00] Line one\n[00:15.00] Line two\n..."
}
```

**Fields:**

| Field   | Type     | Required | Description |
|---------|----------|----------|-------------|
| `lyrics`| `string` | Yes      | Lyrics text. Preferably in LRC (timed) format. Plain text is acceptable |

---

## 3. Error Responses

Addons that fail to fulfill a request should return an appropriate HTTP status code.
Aurora hands every failure on to its window as an error of its own:

```json
{
  "detail": "Addon returned 404"
}
```

- Any status but `2xx`, `4xx` as well as `5xx`: Aurora answers `502` and names the status. What else the add-on said is not passed on.
- An answer that breaks off, is too large or is not JSON: `502`.
- Each of these counts as a failure (see §6).

No error names the address that was asked, which may hold a key.

---

## 4. Caching

Aurora keeps no answers: every search and every lyrics request goes to the add-on, and when the add-on cannot be reached there is nothing older to show.

The one thing it keeps is the stream address of a track that was added to the library, until `expiresAt` or for `stream_ttl_seconds` (see §2.2).

---

## 5. Rate Limiting

Aurora enforces per-addon rate limiting based on the manifest's `aurora.rate_limit_rpm` (default: 60 rpm).
This is a token-bucket algorithm implemented in-house — no external dependency.

When the rate limit is exceeded, Aurora does not ask the add-on and returns HTTP 429 with:
```json
{
  "detail": "Rate limit exceeded for addon org.cc.musiccatalog (60 rpm)"
}
```

---

## 6. Circuit Breaker

Aurora tracks addon health:

- **Success** (a whole JSON answer)**:** resets `fail_count` to 0, updates `last_ok_at`.
- **Failure:** increments `fail_count`, updates `last_fail_at`.
- **Open circuit (3 failures in a row):** for five minutes after the last failure Aurora does not ask the add-on and returns 503. Added songs whose address is still good play on.
- **After that** requests go out again. A success closes the circuit; a failure begins another five minutes.

Health is exposed via `GET /api/addons`:
```json
{
  "data": [
    {
      "id": "abc123",
      "base_url": "https://addon.example.com",
      "name": "CC Music Catalog",
      "version": "1.0.0",
      "enabled": true,
      "fail_count": 0,
      "last_ok_at": "2026-06-25T12:00:00Z",
      "last_fail_at": null
    }
  ],
  "message": "ok"
}
```

---

## 7. SSRF Security Posture

Aurora validates all outbound addon requests to prevent Server-Side Request Forgery:

### DNS Resolution Validation
- Resolved IPs are checked against private/reserved ranges **before** any HTTP request is made, among them:
  - `127.0.0.0/8` (loopback)
  - `10.0.0.0/8` (private)
  - `172.16.0.0/12` (private)
  - `192.168.0.0/16` (private)
  - `169.254.0.0/16` (link-local / cloud metadata)
  - `100.64.0.0/10` (carrier-grade NAT)
  - `::1`, `fc00::/7`, `fe80::/10` (IPv6 loopback/private/link-local)
- DNS rebinding defense: resolved IPs are re-validated at fetch time.

### Scheme Validation
- Only `https://` is allowed by default.
- `http://` is allowed for an add-on on this computer: one added with an address at `localhost`, `127.0.0.1` or `::1`. It is also allowed for one address on the home network after the user said yes to it.
- Such an add-on may name addresses on this computer only with the very host and port it was added with, and only while it is switched on. Other add-ons may name none.

### Add-ons on the home network
- Only `http://` at an address in `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` or `fc00::/7`. Link-local addresses and those of this computer never count.
- The yes is for one origin (scheme, host and port), for the add-on's own answers and its songs. A redirect to another private address or port is refused.
- The address is kept as a number. A name is resolved once, before the user is asked, so links should carry the number as well.

### Request Safeguards
- **Timeouts:** 10 s to connect. 30 s in all for the manifest, search, stream, lyrics and covers. Audio has no limit in all, only 30 s without any data.
- **Size caps:** Manifest 1 MB. Search, stream and lyrics answers 4 MB. Covers 5 MB. Audio has none.
- **Kinds:** Covers must be `image/*`, and not SVG. Audio must be `audio/*`, `video/*`, `application/ogg`, `application/octet-stream` or `binary/octet-stream`.
- **Redirect cap:** Maximum 3 redirects, each hop re-validated for SSRF. A remote address may not redirect to this computer.
- **No header/cookie forwarding:** Aurora never forwards internal headers or cookies to addons. Only `Range` is passed on, for audio.
- **One header of the user's:** an add-on can ask its user for a key, such as `X-Api-Key` or `Authorization`. It is sent to the add-on's own origin only, and not after a redirect has left it.

---

## 8. Aurora Envelope

What Aurora's own server gives its window follows the standard Aurora envelope; an error has `detail` instead:

```json
{
  "data": <payload>,
  "meta": { ... },
  "message": "ok"
}
```

Aurora puts an add-on's answer into this envelope before returning it to the frontend. The `meta.addon_id` field identifies which addon provided the data.

---

## 9. Implementation Notes (Aurora-specific)

### Save-as-Song

When a user saves an addon track, Aurora creates a normal `songs` row:
- `source` = `"addon:<addon_id>"`
- `external_id` = the addon's track ID
- `stream_url` = resolved audio URL
- `stream_url_expires_at` = expiry timestamp (from `expiresAt` or manifest `stream_ttl_seconds`)
- `artwork_url` = track's artwork URL, fetched through Aurora when it is shown
- `file_path` = NULL (not a local file)

The saved song appears in `/api/songs`, can be tagged, filtered, and added to playlists like any other.

### Playback Resolution Order

When playing a song, Aurora resolves the audio source in this order:

1. **Local file** — if `file_path` is set, play locally.
2. **Add-on switched off or removed** — the song does not play, even if its address is still good. It stays in the library.
3. **Fresh stream URL** — if `stream_url` is set and `stream_url_expires_at` is in the future, use it.
4. **Re-resolve** — call the addon's `/stream/{external_id}` to get a fresh URL, update the `songs` row. If the row cannot be updated, that is an error.

### Audio Transport

The window never contacts an add-on or its audio host itself. It plays `/api/songs/{id}/remote-stream` from Aurora's own server, which fetches `stream_url` under the rules of §7 and passes the bytes on, with HTTP Range support.

---

### A Link That Ends Mid-Song

When a `stream_url` breaks off or stops working in the middle of a song, Aurora calls `/stream/{external_id}` once and requests the missing bytes from the new URL with `Range`. It goes on only if the answer is `206` with a full `Content-Range`, the same total size and the same `ETag` as before (or none both times). Otherwise the song fails.

---

## 10. Deltas from EclipseMusic/BeatBoss Research

This protocol is based on research into the EclipseMusic and BeatBoss addon ecosystems. The following deviations were made for Aurora:

| Aspect | Research Finding | Aurora Decision | Rationale |
|--------|-----------------|-----------------|-----------|
| Response shape | Raw JSON objects | Read raw or inside `data`; Aurora's own API answers with `{data, meta, message}` | Existing addons work as they are |
| `aurora` key | Not in Eclipse/BeatBoss | Added as optional extension | Aurora-specific config (TTL, rate limit, capabilities) |
| Manifest `icon` | Optional in both | Kept optional | Aurora doesn't render addon icons in MVP |
| Library sync | BeatBoss has `/libraries` CRUD | Deferred to v2.0 | N24 is proxy-only; library sync is a future feature |
| `contentType` | `"music"`, `"audiobook"`, `"podcast"` | Accepted but not filtered | MVP treats all as audio tracks |
| Stream `expiresAt` | BeatBoss uses Unix timestamp | Adopted with fallback to `stream_ttl_seconds` | Explicit expiry is better than blind TTL |
| Search limit | Varies by addon | Aurora always sends 20 | One page of results per addon |
