<p align="center"><img src="frontend/src-tauri/icons/icon.png" width="96" height="96" alt=""></p>
<h1 align="center">Aurora</h1>

<p align="center">
  <b>Every album has its own northern lights.</b><br>
  A free, open source music player for the music you own. Works offline, needs no account.
</p>

<p align="center">
  <a href="https://github.com/prajithmalepati/Aurora/releases/latest"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/windows-dark.png"><img src="docs/images/windows-light.png" height="46" alt="Download for Windows"></picture></a>
  &nbsp;
  <a href="https://github.com/prajithmalepati/Aurora/releases/latest"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/linux-dark.png"><img src="docs/images/linux-light.png" height="46" alt="Download for Linux"></picture></a>
  &nbsp;
  <a href="https://github.com/prajithmalepati/Aurora/releases/latest"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/android-dark.png"><img src="docs/images/android-light.png" height="46" alt="Download for Android"></picture></a>
</p>

<p align="center">
  <picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/images/skies-still.webp"><img src="docs/images/skies.webp" width="1200" alt="Aurora playing four albums in turn. Northern lights hang over a floor made of album covers, and with each album they take on the colors of its cover: blue for water lilies, ember for a volcano, green for a spring landscape."></picture>
</p>

The light comes from the cover and moves with the music. The floor is your own collection.

## Say what you want to hear

Your library is a wall of covers. Finish the sentence, and the wall moves until only that is left. Keep a mix you like, and new songs that fit join it by themselves.

**This works right here. Press a line:**

<details open>
<summary><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/piano-1890s-dark.png"><img src="docs/images/piano-1890s-light.png" height="44" alt="Play Piano from the 1890s"></picture></summary>
<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/images/mix-still.webp"><img src="docs/images/mix.webp" width="1200" alt="Choosing Piano, then the 1890s. The wall of covers shrinks to four, and playing it turns the light to the color of the first cover."></picture></p>
</details>

<details>
<summary><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/all-1900s-dark.png"><img src="docs/images/all-1900s-light.png" height="44" alt="Play everything from the 1900s"></picture></summary>
<p align="center"><picture><img src="docs/images/mix-1900s.webp" width="1200" alt="The wall moves until 17 covers are left: 40 songs"></picture></p>
</details>

<details>
<summary><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/baroque-dark.png"><img src="docs/images/baroque-light.png" height="44" alt="Play Baroque or Choral"></picture></summary>
<p align="center"><picture><img src="docs/images/mix-baroque.webp" width="1200" alt="The wall moves until Baroque and Choral albums are left: 39 songs"></picture></p>
</details>

Rather type? There is a [query language](docs/guide.md#queries) behind it that also knows how often and how recently you played something.

## On your phone too

Aurora for Android has the same northern lights. Choose your music folder, connect your server, or type a song, which plays through yt-dlp.

<p align="center"><img src="docs/images/phone.webp" width="900" alt="Aurora on a phone: the first start asks what you want to hear, a song plays under northern lights in the blue of its cover, and Mix shows a wall of covers."></p>

## Also in there

<table>
<tr><td><b>Playing</b></td><td>Gapless, crossfade with four curves, ReplayGain, an equalizer (beta), sleep timer, media keys. In a playlist, cut off long starts and ends</td></tr>
<tr><td><b>Finding a song</b></td><td>Title, artist, your own tags or a line of its lyrics, in any order. A typo is no problem, nor is another spelling: <code>bahubali</code> finds Baahubali</td></tr>
<tr><td><b>What goes together</b></td><td>Aurora suggests songs for a playlist and says why, plays songs like the one you hear, and goes on with fitting ones when the queue ends. It learns from your playlists and listening, on your computer</td></tr>
<tr><td><b>Sorting things out</b></td><td>Your own tags, playlists, smart playlists, a playlist from every folder if you like, M3U import and export. Bring playlists over from Spotify, Deezer, Apple Music and YouTube by a link, or all your Spotify playlists at once from its data download. Aurora can watch a folder for new music</td></tr>
<tr><td><b>Another device</b></td><td>Save playlists, tags, history and your own details as one file, and bring them into Aurora on another computer or phone. Songs are found by what they are, wherever they lie there. It is a backup, too</td></tr>
<tr><td><b>Lyrics</b></td><td>They follow the song. Wrong ones are searched again or pasted, late ones set right with one press. Aurora can show how each line sounds, and what it says in English, translated on your computer</td></tr>
<tr><td><b>Your server or cloud</b></td><td>Songs from Jellyfin, Navidrome and other music servers, or from cloud storage such as Nextcloud, stand beside your own. Keep a playlist on your computer to play it offline</td></tr>
<tr><td><b>Looking back</b></td><td>Your year, a month or all time: how long you listened, when, and to what most, with a picture to share. Made on your computer, sent nowhere. Also play counts, history and ListenBrainz</td></tr>
<tr><td><b>Files</b></td><td>FLAC, ALAC, MP3, AAC, Ogg Vorbis, Opus and WAV. Aurora shows the sound of a file and tells you when a FLAC was probably an MP3 before. It only reads your music files and never changes them</td></tr>
<tr><td><b>YouTube</b></td><td>Type a song and it plays, and similar ones follow, through <a href="https://github.com/yt-dlp/yt-dlp">yt-dlp</a>, a program of its own that does not come with Aurora. On Android you choose its file. Off until you use it</td></tr>
<tr><td><b>Add-ons</b></td><td>Connect other sources through an <a href="docs/addon-protocol.md">open protocol</a>. Aurora hosts none</td></tr>
</table>

## Install

Get the file for your system from the [latest release](https://github.com/prajithmalepati/Aurora/releases/latest), open it and choose your music folder, or type a song you want to hear. Songs you do not have play from YouTube, once [yt-dlp](https://github.com/yt-dlp/yt-dlp) is installed: on Windows one press does that, elsewhere Aurora shows you how.

| System | File | Good to know |
|---|---|---|
| Windows | `Aurora_…_x64-setup.exe` | Windows warns about an unknown publisher, because the installer has no paid certificate. Choose **More info**, then **Run anyway**. |
| Debian, Ubuntu | `Aurora_…_amd64.deb` | `sudo apt install ./Aurora_…_amd64.deb` |
| Other Linux | `Aurora_…_amd64.AppImage` | Make it executable and start it. |
| Android 8 or newer | `Aurora_…_arm64.apk` | Open it on the phone. Android asks once whether your browser may install apps. Aurora tells you when there is a newer one. |

## What goes online

Playing music from your computer never needs a connection. This is everything that uses one:

| What | When | What is sent |
|---|---|---|
| Update check | At start | A request to GitHub for the newest version |
| Lyrics lookup | Off until you turn it on | Title, artist, album and length of the song, to lrclib.net or the address you set |
| Lyrics in English | Once for each language, after you press Download | A request to GitHub for its files. The lyrics stay on your computer |
| ListenBrainz | Only after you connect it | The songs you listened to, and when, to ListenBrainz or your own server |
| Last.fm | Only after you connect it, in builds made with Last.fm keys | Your user name and password to sign in, then what plays, the songs you listened to and when |
| YouTube | Off until you switch it on or ask for a song at the first start, then only while you use its page, play its songs, want similar ones or let Aurora find those of a playlist | What you search for and the songs you play, to YouTube, through your own yt-dlp. No name and no account |
| Installing yt-dlp | Once, after you press **Install yt-dlp** on Windows | Windows' installer winget gets it and Deno, which it needs, from their makers. Aurora itself sends nothing |
| Add-ons | Only those you add | Your searches in them and the songs you play from them |
| Your music server | Only after you connect it, then also by itself while Aurora is open | Your sign-in and requests for its songs, covers and lyrics, to that server |
| Your cloud storage | Only after you connect it, then also by itself while Aurora is open | Your sign-in and requests for its files, to that storage |
| An assistant | Off until you let it control Aurora | Aurora itself sends nothing. What the assistant reads, song titles included, goes wherever your assistant sends it |

## More

- [Guide](docs/guide.md): queries, what counts as a play, playback settings, keyboard shortcuts, where your data lives
- [Development](docs/development.md): how it is built, running it from source, tests
- [Report a problem](https://github.com/prajithmalepati/Aurora/issues/new)

## License

Aurora is free software under the [GNU GPL, version 3 or later](LICENSE). Use it, change it and share it. If you pass on a version of your own, keep the credit and keep it open under the same license.

The covers in these pictures are public-domain works from the [Art Institute of Chicago](https://www.artic.edu/open-access).
