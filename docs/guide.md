# Guide

## Search

Type into the search field of **All Songs** what you remember, in any order: `tum hi ho arijit`, or `queen 1979`. Aurora looks in titles, artists, albums, your own tags, genres and years. Capitals, accents and signs do not count, so `beyonce` finds Beyoncé and `acdc` AC/DC. The best match comes first; any column heading still sorts the list your way.

- **Written differently?** When nothing is called what you typed, Aurora shows what comes close: one letter wrong or missing, or an Indian word written another way in Latin letters, such as `bahubali` for Baahubali. Titles in Telugu, Hindi, Tamil, Korean, Japanese, Russian and other scripts are found by their sound: `mahanati` finds మహానటి.
- **Only know a line?** Type three words or more of it. Songs whose lyrics you have opened before are found by any line, which then stands under the title.

## Queries

To write one, open **Mix** and press **Spell it out**. A query combines tag names, playlist names and conditions. Upper and lower case make no difference.

| Write | To get |
|---|---|
| `chill` | songs tagged `chill`, or in a playlist of that name |
| `"deep house"` | quotes for names with spaces |
| `A AND B`, `A OR B`, `NOT A` | also `&`, `\|` and `~` |
| `( … )` | grouping |

A comma ends a tag's name: adding `rock, calm` to a song gives it two tags.

Conditions are written `field:value`:

| Field | Values |
|---|---|
| `artist`, `albumartist`, `album`, `title`, `genre` | part of the name: `artist:satie`. An artist is everybody the song names, guests too |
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

Press the plus beside **Playlists**, then **Bring in from elsewhere**. The same is in **Settings, Music folders, Playlists from elsewhere**. None of it needs an account or a password in Aurora.

- **By its link.** Paste the link of a public playlist on Spotify, Deezer, Apple Music or YouTube. You see its name, how many songs it has and how many of them you have already; then press **Bring in this playlist**. Spotify and YouTube show only the first 100 songs of a list, and Aurora says so. A private playlist has to be made public first. Links from YouTube Music work too; there Aurora takes the artist from the name of the channel.
- **All your Spotify playlists**, with your liked songs, in one go. On Spotify's website, open **Account**, **Account privacy**, and ask for your account data. After a few days Spotify sends you a ZIP file: choose it as it is. Tick what you want. The liked songs become a playlist named **Liked on Spotify**.
- **From a file.** **Bring in a playlist file** reads M3U and M3U8 lists of other players, Aurora's own JSON, and tables (CSV) such as Exportify, Soundiiz and TuneMyMusic save them. A table needs a column with the titles; Aurora also uses the artist, album, length, ISRC and MusicBrainz ID if they are there.

**Undo** in the message afterwards takes the new playlists away again. One that you have changed in the meantime stays.

- **Songs you have** take their place in the list.
- **Songs you do not have** stand in the playlist as gray rows, which are not counted and not played. With [YouTube](#youtube) switched on they are songs of your library that play from there. When such a song comes into your library, from a folder or a server, it takes its place by itself.
- **When Aurora is not sure**, the row shows a song of yours and asks **Is it this one?** After **No**, that song is not offered again.

A song is recognised by its ISRC or MusicBrainz ID. Without one, title and first artist have to be the same, and the length within 3 seconds where the list tells it. If only an addition such as “Remastered 2011” or “feat.” differs, the length is up to 15 seconds off, or one of the two is from a concert album, Aurora asks. A title marked as live is never taken for the studio recording. Names in another script are not guessed.

To take the rest elsewhere, right-click the playlist and choose **Save missing songs as a list**. This is a table with title, artist, album, length, ISRC and MusicBrainz ID.

## Songs that go together

Under the songs of a playlist stand others from your library that go with them, each with the reason: another playlist holds them together, you heard them one after the other, or they share an artist, a tag, a genre or an album. **+** puts one into the playlist, **Others** shows the next ones. With YouTube switched on, **Look on YouTube** asks there for songs like those of the playlist.

The same way, **Keep playing** finds what follows when a queue ends, and **Play similar songs** in the menu of a song fills the queue, both without going online. What you do yourself counts most: the more playlists and plays Aurora knows, the better it gets.

## What counts as a play

A song of at least 30 seconds counts once you have listened to half of it, or to 4 minutes, whichever comes first. In a playlist where the song is trimmed, it is half of the trimmed part.

## Looking back

**Looking back** on the **History** page shows a year, a month or all time: how long you listened, in which months and at what hours, and the songs, albums and artists you heard most. Press a month to open it, an album or an artist to go there, or play your most played songs. In January it begins with the year that has just ended.

**Save picture** makes an image of it to keep or to show around, with the northern lights of the song you played most. It is made on your computer, and nothing is sent anywhere. Songs rank by plays, albums and artists by the time you heard them; a song you skipped halfway adds its time and no play.

## Another computer or phone

**Settings, Music folders, Save your library to a file** writes down all you made in Aurora: playlists with the songs they still wait for, smart playlists, your tags, what you heard and when, details you corrected, and lyrics you chose or moved. On Android it asks where the file goes: Downloads, a memory card or your cloud. Your music files, passwords and settings are not in it.

On the other device, press **Bring in a library from a file** and choose it. Aurora finds the songs by what they are, not by where they lie: by the recording's code, or by title, artist and length. It shows what the file adds before anything changes, and it only adds: what you have stays, a playlist of the same name gets the songs it does not have, and a second time nothing comes twice. So it also brings two libraries together, and it is a backup. Songs that are not on that device wait in their playlists. Open the file again once they are there, and they get their tags and plays.

## Correcting a song's details

Right-click a song, or several selected ones, and choose **Edit details**. What you type stays, also when Aurora reads the file again. It is kept in Aurora's library: your music files are not changed, so other programs do not see it. To go back, open the song's details and press **Use the file's details**.

## Is this FLAC really lossless?

A FLAC keeps every detail of what it is made from. If that was an MP3, the detail was gone before. To find out, open **Edit details** of a song that is a file here, and press **See the sound of this file**.

The picture shows every pitch over the song, low ones at the bottom, and the brighter the louder. MP3 and other lossy files leave out the highest pitches to save room, and there the picture ends in a straight line. Aurora measures where, and says what such a file was probably made from. It also says when a file with 24 bits or 96 kHz holds no more than a CD.

It is a good guess and no proof. Some old recordings end early too, and the very best lossy files cut nothing off, so they look like real ones. Nothing is sent anywhere, and your file is only read.

## Songs released from a film

A single is often its own album, named like `Paper Lanterns (From "Harbor Lights") - Single`. Aurora shows such a song under the album in the quotes, here Harbor Lights. A soundtrack stands under its film too: `Harbor Lights (Original Motion Picture Soundtrack)` is Harbor Lights. All singles of one film are one album, also by different singers and from different folders. Your files are not changed. Lyrics lookups and scrobbles still send the name from the file, and `album:` finds the song by either name. If you want another album, type it in **Edit details**.

## Finding the song that plays

Open the menu of the playing song, in the player bar or on its page, and choose **Show in list**. Aurora goes to the list it plays from and marks its row.

## The queue on the song page

The covers beside the song are the queue. Press one to play it, or drag it to another place. With the keyboard, move to a cover with Tab, then press Alt+Left or Alt+Right. The light show can be changed at the top right.

In **Settings > Look and motion**, **Aurora** decides what the northern lights look like: **Ribbons** are long and clear, **Silk** has deep folds that rise higher, and **Curtains** look like a real aurora from the ground. Pages without covers above them, such as Albums, Mix and Settings, show them over still water. **Aurora behind lists** does the same behind your lists. When it is off, the lights stay above the covers, with calm ground behind your songs.

## Playback

- **Crossfade:** 1 to 12 seconds, with four curves. Equal power is the default and keeps the loudness steady.
- **ReplayGain:** per song or per album, from the values in your files.
- **Aurora's own sound engine (beta):** plays the songs the usual engine cannot open, such as some FLAC files. In Settings you can use it for every song.
- **Headphones:** when they are pulled out or Bluetooth goes, the song is paused at its place. On Windows, headphones that share one device with the speakers cannot be told apart from them.
- **Covers:** from the song's file. A song without a picture of its own takes `cover`, `folder` or `front` (`.jpg`, `.jpeg` or `.png`) from its folder. In a folder named like `CD1` or `Disc 2`, the one above counts too. Songs already in your library get theirs the next time their folder is scanned.
- **Lyrics:** from an `.lrc` file beside the song or from its tags. Looking them up online is off until you turn it on. Then Aurora sends the song's title, artist, album and length to lrclib.net, with its own name and version, and nothing else. Like every website, lrclib.net also sees the internet address the question comes from. Another address can be set under **Settings, Connections, Look up lyrics at**. To hide yours, see [Going online through a proxy](#going-online-through-a-proxy).
- **Pronunciation:** where the words are not in Latin letters, "Show pronunciation" puts under each line how it sounds: romaji for Japanese, pinyin for Chinese, and the same for Korean, the scripts of India, Russian, Greek and others. It is not a translation, and it is made on your computer. Expect mistakes, most of all in names and in Japanese or Chinese characters with more than one reading. Arabic, Hebrew, Persian, Urdu and Thai get none.
- **Wrong lyrics, or none:** press **Wrong lyrics?** under the words, or **Find them yourself** where there are none. You see what lrclib.net has, with its length and its first lines, and can pick one, paste your own, or say that the song has no lyrics. Your choice stays with the song until you press **Let Aurora choose**. A search sends only the words in the search field. If the lyrics Aurora found are all in another language than the song's name or playlist says, it asks before it shows them.
- **Lyrics that run ahead or behind:** press **Too early or late?** under the words, then press a line just as it is sung: all the others move with it. Minus and plus move them by a quarter of a second. Aurora keeps it for that song.
- **Lyrics in English:** "Show translation" puts the English under each line of lyrics in Japanese, Korean, Chinese, Russian, Spanish, Telugu, Hindi or Tamil. The first time, Aurora downloads the files for that language: about 25 to 50 MB, or 210 MB for Telugu, Hindi and Tamil together. After that it needs no connection: the words are translated on your computer and sent nowhere. Expect mistakes.
- **Equalizer:** ten bands, with ready-made shapes for more bass, clearer voices and softer highs. It needs Aurora's own sound engine.
- **Scrobbling:** connect ListenBrainz with your token in Settings. If you run a server of your own that speaks its protocol, give its address too; the token is sent to that address only. Listens wait while you are offline, and go only to the server they were made for. Disconnecting deletes the token and everything still waiting. Last.fm works in builds made with Last.fm keys.

## Music from your server or cloud storage

Both are in **Settings, Connections**. Their songs join your library, and search, tags, playlists and Mix treat them like any other song. Aurora only reads there: nothing is written, moved or deleted. Playing these songs needs the connection, unless you keep them on this computer.

- **Your own music server:** Jellyfin (10.10 or newer), Navidrome, gonic, Airsonic and others that speak the Subsonic protocol. Aurora finds out by itself which one it is. Sign in with your user name and password, or with an API key if your server has them (not Jellyfin).
- **Cloud storage:** anything with a WebDAV address, such as TorBox, Real-Debrid, Nextcloud or a NAS. Choose TorBox or Nextcloud, or **Other (WebDAV)** for the rest. After signing in, choose the folder with your music. The songs are there at once, named after their files and folders; title, artist, album and cover follow while Aurora reads the tags.

While Aurora is open it looks for changes every hour. In the server's row you can choose **Every 15 minutes** or **Only when I ask**, and **Look now** looks at once. When the server cannot be reached, Aurora waits longer each time, up to six hours.

When a look finds many songs gone at once, more than 20 and more than a fifth of what was there, Aurora keeps them all and says so in the server's row. A drive that was not connected often looks like this. **Look again** checks once more. **Mark as unavailable** also looks once more and then marks the songs that are gone. Their tags and places in playlists stay either way. The row counts the songs that are there, and says how many are no longer there.

If you reach your music server at one address at home and at another when you are away, press **Add a second address** in the server's row, type the other one and enter your password or API key again. Aurora first checks that it is the same server and that the sign-in works there. An address outside your home network has to start with `https://`. It uses the second address only when nobody answers at the first, and tries the first again after five minutes. Cloud storage has one address.

Your sign-in stays on this computer, in `secrets.json` in the data folder. For Jellyfin, Aurora does not keep your password, only the sign-in the server gives for it. Removing the server also ends that sign-in, if the server can be reached.

### Keep songs on this computer

Right-click a playlist or an album with songs from your server or cloud storage and choose **Keep on this computer**. Aurora fetches those songs, two at a time, and its head says how many are there. They then play from this computer, also without a connection. Songs you add to the list later are fetched too, and songs you take out of it are removed from this computer again. **Stop keeping** removes the copies, never anything on the server.

**Settings, Connections** shows how much space they take. The limit is 10 GB until you choose another one. At the limit Aurora stops fetching and says so; it never removes songs to make room. The copies are in the folder `kept` in the data folder. Songs from add-ons are never kept; those from [YouTube](#youtube) have a switch of their own.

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

- **It can:** say what is playing, search your library (also with the queries above), play, queue, pause, skip, seek, change volume, repeat and shuffle, make playlists and smart playlists, add songs to playlists, add tags to songs or take them off, and read lyrics already on your computer.
- **It cannot:** delete anything, change settings, scan folders, or see file paths or sign-ins.
- When it has tagged songs or taken tags off, a message says how many. **Undo** there takes back the whole round and nothing else: calls less than 10 seconds apart are one round.
- Aurora sends nothing anywhere for this. What the assistant reads, song titles included, goes wherever your assistant sends it.
- While the setting is on, a file named `assistant.json` in the data folder holds a key that only your user account can read. Any program running as you could use it.

## Other programs that bring new songs

A program on the same computer that puts songs into your music folders can tell Aurora about them. It is off until you turn on **Settings, Connections, Let other programs on this computer ask Aurora to look for new songs**. While it is on and Aurora is open, the file `tools.json` in the data folder holds a port and a key that only your user account can read. It is a new key each time, so read the file before every use. The assistant's key does not work here, nor this one there.

Every call goes to `http://127.0.0.1:<port>` with the key in the header `X-Aurora-Tools`. There are three:

| Call | What it does |
|---|---|
| `POST /api/tools/look` with `{"folder": "/music/New"}` | Looks through a folder of your library, or one inside it. Write the path as Settings shows it. The answer, `{"data": {"started": true}}`, comes at once. |
| `POST /api/tools/waiting` | Tries the songs your playlists wait for again: `{"data": {"found": 2}}` |
| `GET /api/tools/events` | A stream (`text/event-stream`) of what happens |

```sh
curl -X POST http://127.0.0.1:$PORT/api/tools/look -H "X-Aurora-Tools: $KEY" -H "Content-Type: application/json" -d '{"folder": "/music/New"}'
```

The events are `{"event": "look_started"}`, `{"event": "look_done", "new": 3, "changed": 1}`, with `"failed": true` when it did not work, and `{"event": "waiting_found", "songs": 2}`. They are about what programs asked for, not about Aurora's own looks.

Aurora does one of these at a time; a second call is answered with 409 until the first is done. A folder outside your library is refused with 403. No call gives titles or paths, plays anything or changes a file.

## YouTube

Aurora can search and play from YouTube through [yt-dlp](https://github.com/yt-dlp/yt-dlp), a program of its own. Aurora does not contain it, download it or update it. On Windows, press **Install yt-dlp**: Windows' own installer, winget, then gets it from its makers, together with Deno, about 70 MB. Elsewhere Aurora shows the line to type. Type a song at the first start, or switch it on under **Settings, Connections, Play from YouTube**; **YouTube** is then in the side bar.

**On Android** no program can be installed for that, so you give Aurora the file. Press **Download yt-dlp**: your browser gets the newest one from its makers, about 3 MB. Then come back, press **Choose the yt-dlp file** and take it from Downloads. The app has a Python of its own to run it. When songs stop playing, do the same again. An app that was built without Python does not offer YouTube.

This uses a program of your own. YouTube's terms and the law of your country are yours to keep.

- **Similar songs follow.** Press a song that you found and it plays at once; songs that go well after it line up behind it, and when the last of them plays, new ones join. Any song has **Play similar songs** in its menu, also one of your own files: Aurora then looks for it on YouTube first, and where YouTube is off or does not answer, [your library says what goes with it](#songs-that-go-together). **Settings, Playback, Keep playing** switched off lets the music end with the song.
- **New to you:** before you type anything, the page offers to find songs you do not have, like those you played most in the last three months. Nothing is asked before you press **Find some**; then YouTube gets up to four of these songs to look for.
- **Add to library:** the plus on a song's row, or its menu. Until then it is not in your library: it has no tags and no playlists, only your history knows it, and it is not in the queue any more when you open Aurora again. An added song still comes from YouTube each time it plays, unless you save it.
- **Save songs I've played**, under **Settings, Connections**, is off until you switch it on. A song of one of your playlists or your library then becomes a music file once it has played: "Artist - Title", with its title, artist, album, year and cover in it, as far as Aurora knows them. It plays in any player that knows Opus or AAC, and in Aurora without a connection and without yt-dlp. The sound is exactly what YouTube sent, about 130 kbit/s. The files are in a folder of their own, **Aurora kept songs**, beside your music; **Folder for these songs** puts it somewhere else and moves them along. They are yours: Aurora removes none, also not when you switch this off. One that you move elsewhere or delete is not saved again, unless you switch this off and on. They share the limit with the [lists you keep](#keep-songs-on-this-computer); when it is reached, no more are saved. Aurora does not read this folder as music, so that no song is there twice. On Android the files stay inside the app.
- **Songs of your playlists that you do not have** become songs of your library while YouTube is switched on: they have their album and length, take tags of your own and are in Mix. One that came only with a playlist, and that you never tagged, played, edited or chose, goes when you delete that playlist. When such a song plays for the first time, Aurora looks for the recording's code (ISRC) if the playlist has it, then for the artist and title, then for the title and the film or album. It takes a song only if its title fits, somebody who sings it or its film is named with it, and the length is within 5 seconds; a label's own video of a film's song may be up to 15 seconds longer or shorter. Without a length, only one from a verified or an artist's channel will do. Live recordings, covers, karaoke, remixes and the like are left alone unless your playlist asks for one. Otherwise the row says **Not found on YouTube** and is passed over. What was found is kept with the song. When a file of it comes into your library, the file takes over its tags, playlists and plays.
- **Look all up**, above a playlist with songs that were not looked up yet, looks for all of them, one after the other with a short pause. It goes on while you do something else, and what you play goes first. Closed in the middle, Aurora goes on with it half a minute after its next start. **Stop** ends it, and pressing the button again goes on with those that are left, then asks once more for those that were not found. When YouTube refuses more searches, Aurora says so and waits an hour.
- **Choose on YouTube…**, in the menu of such a song, is for a song that was not found, or found wrongly: search, press a song to hear it, then **Use this one**. No search changes your choice.
- **Lyrics** of a song from YouTube are looked up like those of a file, if you have turned that on. Aurora asks with the names your playlist gives the song, or with the title of the video without "Official Video" and the like.
- **Where Aurora looks for yt-dlp:** in the folders of your `PATH`, then where Scoop, winget, Chocolatey, Homebrew, pipx and uv put programs.
- **Install Deno as well** if you install yt-dlp by hand; on Windows, **Settings, Connections** then offers it. yt-dlp needs a [JavaScript runtime](https://github.com/yt-dlp/yt-dlp/wiki/EJS) for YouTube, and without one some songs may not play. Take [Deno](https://deno.com): Aurora does not read yt-dlp's own settings, so another one switched on there has no effect.
- **What you heard:** songs you play there stand in your **History** and count in **Looking back**, also when they are not in your library. Add one later, and it keeps its plays.
- **When YouTube refuses it:** YouTube changes often, and an older yt-dlp then stops working. Aurora says so; update yt-dlp the way you installed it (`winget upgrade yt-dlp.yt-dlp` after **Install yt-dlp**), or choose a newer file on Android. It can also refuse for a while after many searches or songs; then only waiting helps.
- **What YouTube learns:** what you search for and the songs you play, as well as the address your connection comes from. It is asked only while you use the page, play its songs, want similar ones or let Aurora find those of a playlist, without an account and without cookies. If you have set a proxy, yt-dlp is told to use it.

## Add-ons

An add-on is an online source someone runs at an address of its own. Aurora brings none. Type its address under **Settings, Connections, Add an add-on**.

- **On your home network:** when the address starts with `http://` and belongs to another device at home, Aurora asks first. With your yes it reaches exactly that address and port for this add-on, and nothing else on your network. If you typed a name, Aurora keeps the number it stands for, so give that device a fixed address.
- **With a key:** if the add-on asks for one, press **It needs a key**, or **Key for this add-on** in its row, and type the header's name and value. The key is kept in `secrets.json` in the data folder, sent to that add-on's own address only, and never shown again. Over `http://` it travels unprotected on your network. Removing the add-on erases it.
- **When a link ends in the middle of a song:** Aurora asks the add-on once for a new one and goes on where it was, if it is the same file.

## Going online through a proxy

Every service you reach on the internet sees the address the question comes from. If you have a proxy, such as one of your VPN, one of your own, or Tor on this computer, the services see its address instead. Aurora brings none. Type it under **Settings, Connections, Proxy**: `socks5://127.0.0.1:9050` for Tor, or an address that starts with `http://` or `https://`, and a user name and password if it needs them. Aurora tries it once and says whether it works.

- **What goes through it:** looking up lyrics, listens, Discover, add-ons, music servers and cloud storage outside your home, loading languages for the translation, and Aurora's updates. The proxy also looks up their names.
- **When it does not answer:** the request fails. Aurora never tries again without it. Remove the proxy to go online directly.
- **What does not:** this computer and your home network. An address counts as home when it is a number of a home network, a name without a dot, or a name that ends in `.local`, `.lan`, `.home`, `.internal`, `.home.arpa`, `.localhost` or `.localdomain`. Any other name goes through the proxy, also when it leads to a device at home.
- **Links** open in your browser, which has settings of its own. So have the parts of your system that Aurora stands on, such as WebView2, which draws its window on Windows.
- A change counts from the next request on. A song or a download that is already running ends the way it began.
- **Add-ons outside your home** need an address that starts with `https://`, and so does everything they lead to: songs, pictures and lyrics.
- An add-on's address on your home network has to be typed as a number, or as a name that counts as home.

The address, user name and password are kept in `secrets.json` in the data folder. The user name and password are never shown again.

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

To change a key, press `?` and click its outlined key: next and previous song, volume, mute, shuffle, repeat, search (`/`), settings and Now Playing. Press the new key, which can be a letter, another character or `F1` to `F12`. Space, the arrows, Escape, Enter, Tab, the digits, `?` and anything with Ctrl, Cmd or Alt stay as they are. **Reset keys** brings the usual ones back.

## Where your data lives

| System | Folder |
|---|---|
| Linux | `~/.local/share/Aurora` |
| Windows | `%LOCALAPPDATA%\Aurora\Aurora` |

It holds the library database, cover pictures and playlist pictures. Your music stays where it is. Before an update changes the database, Aurora saves a copy next to it. `secrets.json` there holds your sign-ins: leave it out if you share the folder.
