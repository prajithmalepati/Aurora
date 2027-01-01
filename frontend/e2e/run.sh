#!/usr/bin/env bash
# Browser checks from nothing: tones, a server on scratch data, the dev window, then the scenarios.
# Usage: e2e/run.sh <server binary> [arguments of playback.mjs]. Needs ffmpeg.
set -euo pipefail
server=$(realpath "$1"); shift
cd "$(dirname "$0")/.."
work=$(mktemp -d)
pids=()
trap 'kill "${pids[@]}" 2>/dev/null || true; wait 2>/dev/null || true; rm -rf "$work"' EXIT

mkdir -p "$work/audio" "$work/data/img"
track=0
tone() { # file, seconds, sample rate, encoder options
  local file=$1 seconds=$2 rate=$3; shift 3
  track=$((track + 1))
  ffmpeg -loglevel error -f lavfi -i "sine=frequency=$((300 + track * 40)):duration=$seconds:sample_rate=$rate" "$@" \
    -metadata "title=Tone $file" -metadata "artist=Test Artist" -metadata "album=Test Album" \
    -metadata "album_artist=Test Album Artist" -metadata date=2001 -metadata genre=Electronic \
    -metadata "track=$track" -metadata disc=1 "$work/audio/$file"
}
tone tone_16_44.flac 5 44100 -sample_fmt s16
tone tone_24_96.flac 5 96000 -sample_fmt s32
tone tone_24_192.flac 5 192000 -sample_fmt s32
tone tone.mp3 5 44100 -b:a 192k
tone tone.ogg 5 44100 -c:a libvorbis
tone tone.opus 5 48000 -c:a libopus
tone tone.m4a 5 44100 -c:a aac
tone tone.wav 5 44100
tone len_20s.flac 20 44100 -sample_fmt s16
tone len_45s.flac 45 44100 -sample_fmt s16
tone len_300s.flac 300 44100 -sample_fmt s16
# just long enough to count as a listen, which takes 30 s
tone tone_31s.flac 31 44100 -sample_fmt s16

# lyrics are asked for at a stand-in the scenarios start themselves, never at the real LRCLIB
export AURORA_LRCLIB_URL=http://127.0.0.1:8012
# and YouTube at a stand-in for yt-dlp in a folder of its own, never through the one installed here
stand_in=stand_in_yt_dlp
[[ $server != *.exe ]] || stand_in+=.exe
export AURORA_E2E_YTDLP=$work/yt-dlp AURORA_YTDLP=$work/yt-dlp/$stand_in AURORA_YTDLP_FILES=http://127.0.0.1:8013
# the same stand-in takes the place of winget, and installs itself
export AURORA_WINGET=$work/yt-dlp/winget${stand_in#stand_in_yt_dlp}
mkdir -p "$AURORA_E2E_YTDLP"
cp "$(dirname "$server")/examples/$stand_in" "$AURORA_YTDLP" ||
  { echo "cargo build -p aurora_server --examples makes the stand-in for yt-dlp" >&2; exit 1; }
cp "$AURORA_YTDLP" "$AURORA_WINGET"
export AURORA_E2E_SERVER=$server
export AURORA_E2E_API=http://127.0.0.1:8011 AURORA_E2E_APP=http://localhost:5181 AURORA_E2E_AUDIO=$work/audio
# whoever already answers on these ports would be tested, and written to, in their place
for url in "$AURORA_E2E_APP" "$AURORA_E2E_API"; do
  ! curl -s -o /dev/null "$url" || { echo "$url is already taken" >&2; exit 1; }
done
AURORA_DATA_DIR=$work/data AURORA_DB_PATH=$work/data/aurora.db AURORA_PLAYLIST_IMAGES_DIR=$work/data/img \
  AURORA_PORT=8011 "$server" > "$work/server.log" 2>&1 & pids+=($!)
node node_modules/vite/bin/vite.js --port 5181 --strictPort > "$work/vite.log" 2>&1 & pids+=($!)
for _ in $(seq 60); do
  curl -sf -o /dev/null "$AURORA_E2E_APP" && curl -sf -o /dev/null "$AURORA_E2E_API/api/songs?limit=1" && break
  sleep 1
done
for pid in "${pids[@]}"; do
  kill -0 "$pid" 2>/dev/null || { echo "the server or the window stopped" >&2; tail -n 40 "$work/server.log" "$work/vite.log"; exit 1; }
done

node e2e/playback.mjs "$@" || { code=$?; tail -n 40 "$work/server.log" "$work/vite.log"; exit $code; }
