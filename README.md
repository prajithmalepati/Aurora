<h1 align="center">Aurora</h1>

<p align="center">
  A music player for the music you own.<br>
  Free and open source, for Windows and Linux.
</p>

<p align="center">
  <a href="https://github.com/prajithmalepati/Aurora/releases/latest"><b>Download</b></a>
  &nbsp;·&nbsp; <a href="docs/guide.md">Guide</a>
  &nbsp;·&nbsp; <a href="docs/development.md">Build it yourself</a>
</p>

<p align="center">
  <img src="docs/images/mix.webp" width="1080" alt="Aurora's Mix screen: a wall of album covers, sorted by colour, under the words Play everything">
</p>

Point Aurora at your music folder and your collection becomes a wall of covers. Say what you want to hear, and the wall moves until only that is left. No account, no subscription, and nothing about your library leaves your computer unless you ask for it.

## Say it, play it

Pick a few things and the title says what will play. Press a word to drop it, or press a cover to start there.

> Play **Piano** or **Chamber** from the **1890s** without **Erik Satie**

Keep a mix you like and it stays up to date by itself: new songs that fit simply appear in it. If you would rather type, there is a [query language](docs/guide.md#queries) behind it that also knows how often and how recently you played something.

<p align="center">
  <img src="docs/images/mix-filtered.webp" width="1080" alt="The same wall after picking two genres and a decade">
</p>

## Now playing

The cover fills the room with its own light, and the light follows the music. Turn it down or off in Settings if you prefer it calm.

<p align="center">
  <img src="docs/images/now-playing.webp" width="1080" alt="The Now Playing screen, lit by the cover of the current album">
</p>

## Also in there

| | |
|---|---|
| **Playing** | Gapless, crossfade with four curves, ReplayGain, trim points for the start and end of a song, sleep timer, media keys |
| **Sorting things out** | Your own tags, playlists, smart playlists, albums, folders, M3U import and export, a folder watcher for new files |
| **Listening** | Play counts and history, lyrics that follow the song, ListenBrainz |
| **Files** | FLAC, ALAC, MP3, AAC, Ogg Vorbis, Opus and WAV. Aurora only reads your music files and never changes them |
| **Add-ons** | Connect other sources through an [open protocol](docs/addon-protocol.md). Aurora comes with none and hosts none |

## Install

Get the file for your system from the [latest release](https://github.com/prajithmalepati/Aurora/releases/latest).

| System | File | |
|---|---|---|
| Windows | `Aurora_…_x64-setup.exe` | Windows warns about an unknown publisher, because the installer has no paid certificate. Choose **More info**, then **Run anyway**. |
| Debian, Ubuntu | `Aurora_…_amd64.deb` | `sudo apt install ./Aurora_…_amd64.deb` |
| Other Linux | `Aurora_…_amd64.AppImage` | Make it executable and start it. |

Then choose **Add a music folder**. That is the whole setup.

## What goes online

Playing music never needs a connection. This is everything that uses one:

| | When | What is sent |
|---|---|---|
| Update check | At start | A request to GitHub for the newest version |
| Lyrics lookup | Off until you turn it on | Title, artist, album and length of the song, to lrclib.net |
| ListenBrainz | Only after you connect it | The songs you listened to, and when |
| Add-ons | Only those you add | Your searches in them and the songs you play from them |

## More

- [Guide](docs/guide.md): queries, what counts as a play, playback settings, keyboard shortcuts, where your data lives
- [Development](docs/development.md): how it is built, running it from source, tests
- [Report a problem](https://github.com/prajithmalepati/Aurora/issues/new)

## License

[GPL-3.0-or-later](LICENSE). The covers in the pictures above are public-domain works from the [Art Institute of Chicago](https://www.artic.edu/open-access).
