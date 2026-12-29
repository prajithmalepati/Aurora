# demo-songs.sh <dir>: a small library with covers for the pictures. Silent files, made-up words.
set -euo pipefail
covers="$(dirname "$0")/covers"
n=0
while IFS='|' read -r artist album year genre tracks; do
  n=$((n + 1))
  folder="$1/$artist/$album"
  mkdir -p "$folder"
  track=0
  IFS=';' read -ra titles <<< "$tracks"
  for title in "${titles[@]}"; do
    track=$((track + 1))
    ffmpeg -v error -y -f lavfi -t 200 -i anullsrc=r=8000:cl=mono -i "$covers/$(printf %02d "$n").jpg" -map 0:a -map 1:v -c:v copy -disposition:v attached_pic \
      -metadata title="$title" -metadata artist="$artist" -metadata album="$album" -metadata album_artist="$artist" \
      -metadata date="$year" -metadata genre="$genre" -metadata track="$track" "$folder/$(printf %02d "$track") $title.flac" < /dev/null
  done
done <<'ALBUMS'
Modest Mussorgsky|Night on Bald Mountain|1867|Orchestral|Night on Bald Mountain
Erik Satie|Gnossiennes|1893|Piano|No. 1;No. 2;No. 3
Claude Debussy|Suite bergamasque|1905|Piano|Menuet;Clair de lune;Passepied
Maurice Ravel|Miroirs|1905|Piano|Noctuelles;Alborada del gracioso
Scott Joplin|Solace|1909|Ragtime|Solace
Gustav Mahler|Das Lied von der Erde|1911|Orchestral|Der Abschied
Antonín Dvořák|American Quartet|1893|Chamber|Allegro ma non troppo;Lento;Finale
Franz Liszt|Années de pèlerinage|1855|Piano|Vallée d'Obermann;Au lac de Wallenstadt
Gabriel Fauré|Après un rêve|1878|Classical|Après un rêve
Barbara Strozzi|Arie, Op. 8|1664|Baroque|Che si può fare
Fanny Hensel|Das Jahr|1841|Piano|June;September
Louise Farrenc|Nonet|1849|Chamber|Adagio cantabile;Scherzo
ALBUMS
printf '[00:00.50]Lanterns on the harbor wall\n[00:20.00]Counting boats that never call\n[00:40.00]Northern lights above the pier\n[01:00.00]Say the tide will bring you here\n' \
  > "$1/Modest Mussorgsky/Night on Bald Mountain/01 Night on Bald Mountain.lrc"
