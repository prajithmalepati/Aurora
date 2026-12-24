# Guide

## Queries

A query combines tag names, playlist names and conditions. Upper and lower case make no difference.

| Write | To get |
|---|---|
| `chill` | songs tagged `chill`, or in a playlist of that name |
| `"deep house"` | quotes for names with spaces |
| `A AND B`, `A OR B`, `NOT A` | also `&`, `\|` and `~` |
| `( … )` | grouping |

Conditions are written `field:value`:

| Field | Values |
|---|---|
| `artist`, `albumartist`, `album`, `title`, `genre` | part of the name: `artist:satie` |
| `year` | `year:1990`, `year:>=2000`, `year:1990..1999` |
| `duration` | seconds: `duration:>300` |
| `format` | `format:flac` |
| `played` | times played: `played:0`, `played:>5` |
| `last_played` | `last_played:never`, `last_played:<30d` (within 30 days), `last_played:>1y` (longer ago) |
| `added` | like `last_played`: `added:<2w` |
| `track`, `tagcount` | a number: `tagcount:0` finds songs without tags |

Times are written with `d`, `w`, `m` or `y`. Some examples:

```
electronic AND (chill OR ambient) AND NOT live
genre:jazz AND (year:>=2000 OR tagcount:0)
last_played:never AND added:<30d
played:>5 AND NOT "gym"
```

A saved query is a smart playlist. It is worked out again every time you open it.

## Smart playlists

A smart playlist fills itself by a rule, so you never add songs to it by hand. Press **+** beside **Smart playlists** in the side bar, choose what belongs in it, then press **Save mix**.

| Rule | What it holds |
|---|---|
| `added:<1m` | what you added in the last month |
| `played:0` | songs you have never played |
| `genre:jazz AND year:1990..1999` | jazz from the 1990s |

## Bringing in a playlist

**Settings, Folders, Bring in a playlist** reads M3U and M3U8 lists of other players, Aurora's own JSON, and tables (CSV) such as Exportify, Soundiiz and TuneMyMusic save them. A table needs a column with the titles; Aurora also uses the artist, album, length, ISRC and MusicBrainz ID if they are there.

- **Songs you have** take their place in the list.
- **Songs you do not have** stand in the playlist as gray rows. They are not played or counted. When such a song comes into your library, from a folder or a server, it takes its place by itself.
- **When Aurora is not sure**, the row shows a song of yours and asks **Is it this one?** After **No**, that song is not offered again.

To take the rest elsewhere, right-click the playlist and choose **Save missing songs as a list**. This is a table with title, artist, album, length, ISRC and MusicBrainz ID.

## What counts as a play

A song of at least 30 seconds counts once you have listened to half of it, or to 4 minutes, whichever comes first. In a playlist where the song is trimmed, it is half of the trimmed part.

## Correcting a song's details

Right-click a song, or several selected ones, and choose **Edit details**. What you type stays, also when Aurora reads the file again. It is kept in Aurora's library: your music files are not changed, so other programs do not see it. To go back, open the song's details and press **Use the file's details**.

## Finding the song that plays

Open the menu of the playing song, in the player bar or on its page, and choose **Show in list**. Aurora goes to the list it plays from and marks its row.

## The queue on the song page

The covers beside the song are the queue. Press one to play it, or drag it to another place. With the keyboard, move to a cover with Tab, then press Alt+Left or Alt+Right. The light show can be changed at the top right.

## Playback

- **Crossfade:** 1 to 12 seconds, with four curves. Equal power is the default and keeps the loudness steady.
- **ReplayGain:** per song or per album, from the values in your files.
- **Aurora's own sound engine (beta):** plays the songs the usual engine cannot open, such as some FLAC files. In Settings you can use it for every song.
- **Headphones:** when they are pulled out or Bluetooth goes, the song is paused at its place. On Windows, headphones that share one device with the speakers cannot be told apart from them.
- **Lyrics:** from an `.lrc` file beside the song or from its tags. Looking them up online is off until you turn it on.
- **Pronunciation:** where the words are not in Latin letters, "Show pronunciation" puts under each line how it sounds: romaji for Japanese, pinyin for Chinese, and the same for Korean, the scripts of India, Russian, Greek and others. It is not a translation, and it is made on your computer. Expect mistakes, most of all in names and in Japanese or Chinese characters with more than one reading. Arabic, Hebrew, Persian, Urdu and Thai get none.
- **Scrobbling:** connect ListenBrainz with your token in Settings. Listens wait while you are offline. Disconnecting deletes the token and everything still waiting. Last.fm works in builds made with Last.fm keys.

## Music from your server or cloud storage

Both are in **Settings, Connections**. Their songs join your library, and search, tags, playlists and Mix treat them like any other song. Aurora only reads there: nothing is written, moved or deleted. Playing these songs needs the connection, unless you keep them on this computer.

- **Your own music server:** Jellyfin (10.10 or newer), Navidrome, gonic, Airsonic and others that speak the Subsonic protocol. Aurora finds out by itself which one it is. Sign in with your user name and password, or with an API key if your server has them (not Jellyfin).
- **Cloud storage:** anything with a WebDAV address, such as TorBox, Real-Debrid, Nextcloud or a NAS. Choose TorBox or Nextcloud, or **Other (WebDAV)** for the rest. After signing in, choose the folder with your music. The songs are there at once, named after their files and folders; title, artist, album and cover follow while Aurora reads the tags.

While Aurora is open it looks for changes every hour. In the server's row you can choose **Every 15 minutes** or **Only when I ask**, and **Look now** looks at once. When the server cannot be reached, Aurora waits longer each time, up to six hours.

When a look finds many songs gone at once, more than 20 and more than a fifth of what was there, Aurora keeps them all and says so in the server's row. A drive that was not connected often looks like this. **Look again** checks once more. **Mark as unavailable** also looks once more and then marks the songs that are gone. Their tags and places in playlists stay either way.

If you reach your music server at one address at home and at another when you are away, add the other one under **Second address** in the server's row and enter your password or API key again. Aurora first checks that it is the same server and that the sign-in works there. An address outside your home network has to start with `https://`. It uses the second address only when nobody answers at the first, and tries the first again after five minutes. Cloud storage has one address.

Your sign-in stays on this computer, in `secrets.json` in the data folder. For Jellyfin, Aurora does not keep your password, only the sign-in the server gives for it. Removing the server also ends that sign-in, if the server can be reached.

### Keep songs on this computer

Right-click a playlist or an album with songs from your server or cloud storage and choose **Keep on this computer**. Aurora fetches those songs, two at a time, and its head says how many are there. They then play from this computer, also without a connection. Songs you add to the list later are fetched too, and songs you take out of it are removed from this computer again. **Stop keeping** removes the copies, never anything on the server.

**Settings, Connections** shows how much space they take. The limit is 10 GB until you choose another one. At the limit Aurora stops fetching and says so; it never removes songs to make room. The copies are in the folder `kept` in the data folder. Songs from add-ons are never kept.

### TorBox, step by step

You need a TorBox account with music files in it. Aurora only reads them.

1. In Aurora, open **Settings**, then **Connections**. Beside **Connect cloud storage**, press **Connect**.
2. Choose **TorBox**. The address, `https://webdav.torbox.app`, is filled in for you.
3. Type the email of your TorBox account and its password. If you signed up with Google or Apple, type `torbox` as the user name and your TorBox API key as the password.
4. Press **Connect**. If TorBox shows folders, choose the one with your music, or **All folders**, and press **Add**.
5. Wait while Aurora reads the files. The songs join your library.

A file you have just added to TorBox can take up to 15 minutes to appear. To skip the wait, open `https://webdav.torbox.app/refresh/` in your browser and sign in, then press **Look now** in Aurora.

This follows [TorBox's own page about WebDAV](https://support.torbox.app/en/articles/14662867-torbox-webdav).

## Assistants

An assistant that speaks MCP (the Model Context Protocol), running on the same computer, can control Aurora. It is off until you turn on **Settings, Connections, Let an assistant control Aurora**. Copy the lines shown there into your assistant's configuration and keep Aurora open.

- **It can:** say what is playing, search your library (also with the queries above), play, queue, pause, skip, seek, change volume, repeat and shuffle, make playlists, add songs to them, add tags, and read lyrics already on your computer.
- **It cannot:** delete anything, remove tags, change settings, scan folders, or see file paths or sign-ins.
- Aurora sends nothing anywhere for this. What the assistant reads, song titles included, goes wherever your assistant sends it.
- While the setting is on, a file named `assistant.json` in the data folder holds a key that only your user account can read. Any program running as you could use it.

## Keyboard

| Key | What it does |
|---|---|
| `Space` | Play or pause |
| `←` `→` | 5 seconds back / forward |
| `N` / `P` | Next / previous song |
| `[` `]` | Volume |
| `M` | Mute |
| `L` / `R` | Shuffle / repeat |
| `F` | Now Playing |
| `/` or `Ctrl F` | Search |
| `1` to `9` | Open a playlist |
| `S` | Settings |
| `Ctrl Shift F` | Fullscreen |
| `Esc` | Close what is open |
| `?` | All shortcuts |

## Where your data lives

| System | Folder |
|---|---|
| Linux | `~/.local/share/Aurora` |
| Windows | `%LOCALAPPDATA%\Aurora\Aurora` |

It holds the library database, cover pictures and playlist pictures. Your music stays where it is. Before an update changes the database, Aurora saves a copy next to it.
