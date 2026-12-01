#!/usr/bin/env bash
# Split every release archive larger than GitHub's 2 GiB asset cap into parts it accepts.
#
# A part is a byte range of the finished archive, so joining them reproduces the file whose digest
# the manifest already carries; the downloader verifies that joined digest, which is what proves the
# parts are complete and belong together.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="${1:-$ROOT/.dsh/release}"
PART_BYTES="${PART_BYTES:-1932735283}"   # 1.8 GiB, under the 2 GiB cap
cd "$DIR"
for archive in *.tar.zst audio.cpp-source.zip; do
  [ -f "$archive" ] || continue
  size=$(stat -c %s "$archive")
  if [ "$size" -le "$PART_BYTES" ]; then continue; fi
  echo "splitting $archive ($size bytes)"
  rm -f "$archive".part*
  split -b "$PART_BYTES" -d -a 2 "$archive" "$archive.part"
  for part in "$archive".part*; do mv "$part" "$part.bin"; done
done
echo
echo 'parts:'
for part in *.part*.bin; do [ -f "$part" ] && printf '  %-44s %s bytes\n' "$part" "$(stat -c %s "$part")"; done
