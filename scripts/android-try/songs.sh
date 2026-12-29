#!/usr/bin/env bash
# songs.sh <folder>: five test songs, each one tone of its own pitch, so that a recording tells which song is heard.
# 1-2-3 show the joins without a fade, 3 carries a loudness tag, 1 and 2 carry a picture and there are words for 2.
set -euo pipefail
out=$1; mkdir -p "$out"
ffmpeg -v error -y -f lavfi -i color=c=0x2a7f62:s=600x600 -frames:v 1 "$out/cover.jpg"
song() { # number frequency ending extra...
  local n=$1 f=$2 end=$3; shift 3
  ffmpeg -v error -y -f lavfi -i "sine=frequency=$f:sample_rate=44100:duration=75" "$@" -af "volume=4" -ac 2 \
    -metadata title="Tone $n" -metadata artist="Test Tones" -metadata album="Five Tones" -metadata track="$n" \
    "$out/0$n - Tone $n.$end"
}
# a picture inside the file, as most bought music has it; the lock screen shows it
ffmpeg -v error -y -f lavfi -i color=c=0xd07a20:s=600x600 -frames:v 1 "$out/../inside.jpg"
song 1 330 flac
song 2 440 flac
for f in "$out/01 - Tone 1.flac" "$out/02 - Tone 2.flac"; do
  ffmpeg -v error -y -i "$f" -i "$out/../inside.jpg" -map 0:a -map 1:v -c copy -disposition:v attached_pic "$out/../with-picture.flac"
  mv "$out/../with-picture.flac" "$f"
done
song 3 587 flac -metadata REPLAYGAIN_TRACK_GAIN="-6.00 dB"
song 4 784 mp3 -b:a 192k
song 5 1047 m4a -c:a aac -b:a 192k
printf '[00:01.00]one test line\n[00:05.00]another test line\n' > "$out/02 - Tone 2.lrc"
ls -l "$out"
