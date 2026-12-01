#!/usr/bin/env bash
# Write the manifest the plugin reads, from the archives (and their parts) beside this script.
#   ./scripts/make-assets.sh <release-base-url> > runtime/assets.json
set -euo pipefail
: "${1:?usage: make-assets.sh <release-base-url>}"
sha() { sha256sum "$1" | cut -d' ' -f1; }
bytes() { stat -c %s "$1"; }
printf '{\n  "version": 1,\n  "files": {\n'
first=1
for archive in *.tar.zst audio.cpp-source.zip; do
  [ -f "$archive" ] || continue
  [ "$first" -eq 1 ] || printf ',\n'
  first=0
  printf '    "%s": { "sha256": "%s", "bytes": %s' "$archive" "$(sha "$archive")" "$(bytes "$archive")"
  shopt -s nullglob
  parts=("$archive".part*.bin)
  shopt -u nullglob
  if [ "${#parts[@]}" -gt 0 ]; then
    printf ', "parts": ['
    pfirst=1
    for part in "${parts[@]}"; do
      [ "$pfirst" -eq 1 ] || printf ', '
      pfirst=0
      printf '{ "name": "%s", "sha256": "%s", "bytes": %s }' "$part" "$(sha "$part")" "$(bytes "$part")"
    done
    printf ']'
  fi
  printf ' }'
done
printf '\n  }\n}\n'
