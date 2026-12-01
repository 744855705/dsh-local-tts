#!/usr/bin/env bash
# Write the manifest the plugin reads, filled from the archives beside this script.
#   ./make-assets.sh <release-base-url> > runtime/assets.json
set -euo pipefail
: "${1:?usage: make-assets.sh <release-base-url>}"
printf '{\n  "version": 1,\n  "files": {\n'
first=1
for file in *.tar.zst audio.cpp-source.zip; do
  [ -f "$file" ] || continue
  [ "$first" -eq 1 ] || printf ',\n'
  first=0
  printf '    "%s": { "sha256": "%s", "bytes": %s }' \
    "$file" "$(sha256sum "$file" | cut -d' ' -f1)" "$(stat -c %s "$file")"
done
printf '\n  }\n}\n'
