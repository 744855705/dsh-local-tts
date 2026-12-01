#!/usr/bin/env bash
# Pack the release archives: one per model line and precision, plus the runtime source.
#
# Deliberately gentle. Compression at high levels with many threads holds gigabytes of dictionary
# per worker, and on a machine whose memory is already swapping that is how a box goes down. This
# script packs one archive at a time, at a low level, and syncs between archives.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
INSTALLED="${1:-$ROOT/.dsh/models/installed}"
OUT="${2:-$ROOT/.dsh/release}"
LEVEL="${ZSTD_LEVEL:-3}"
THREADS="${ZSTD_THREADS:-2}"

mkdir -p "$OUT"
echo "packing from $INSTALLED into $OUT (zstd -$LEVEL -T$THREADS)"

# Archive, model line, weight file. One row per asset the release publishes.
ASSETS=(
  "qwen3-tts-1.7b-f16.tar.zst|qwen3-tts-1.7b|qwen3-tts-12hz-1.7b-customvoice-bf16.gguf"
  "qwen3-tts-1.7b-q8_0.tar.zst|qwen3-tts-1.7b|qwen3-tts-12hz-1.7b-customvoice-q8_0.gguf"
  "qwen3-tts-0.6b-f16.tar.zst|qwen3-tts-0.6b|qwen3-tts-12hz-0.6b-customvoice-bf16.gguf"
  "qwen3-tts-0.6b-q8_0.tar.zst|qwen3-tts-0.6b|qwen3-tts-12hz-0.6b-customvoice-q8_0.gguf"
  "cosyvoice3-f32.tar.zst|cosyvoice3|cosyvoice3-f32.gguf"
  "cosyvoice3-q8_0.tar.zst|cosyvoice3|cosyvoice3-q8_0.gguf"
  "kokoro-82m-q8.tar.zst|kokoro-82m|kokoro-82m-q8_0.gguf"
)

for asset in "${ASSETS[@]}"; do
  IFS='|' read -r archive line file <<< "$asset"
  source="$INSTALLED/$line/$file"
  if [ ! -f "$source" ]; then
    echo "skip $archive: $source is not installed" >&2
    continue
  fi
  echo "packing $archive"
  # The archive holds one directory named after the line, which is the path the plugin expands.
  tar -C "$INSTALLED/$line" --transform "s,^\./,$line/," -cf - "./$file" | zstd -"$LEVEL" -T"$THREADS" -q -f -o "$OUT/$archive"
  zstd -t -q "$OUT/$archive"
  sync "$OUT/$archive"
  printf '  %s  %s bytes\n' "$archive" "$(stat -c %s "$OUT/$archive")"
done

# The runtime source: a zip, because the plugin expands it with its own reader.
SOURCE="$ROOT/.dsh/vendor/audio.cpp-main"
if [ -d "$SOURCE" ]; then
  echo "packing audio.cpp-source.zip"
  staging="$(mktemp -d)"
  cp -a "$SOURCE" "$staging/audio.cpp-main"
  rm -rf "$staging/audio.cpp-main/.git"
  rm -f "$OUT/audio.cpp-source.zip"
  ( cd "$staging" && bsdtar -a -cf "$OUT/audio.cpp-source.zip" audio.cpp-main )
  rm -rf "$staging"
  sync "$OUT/audio.cpp-source.zip"
  printf '  audio.cpp-source.zip  %s bytes\n' "$(stat -c %s "$OUT/audio.cpp-source.zip")"
else
  echo "skip audio.cpp-source.zip: $SOURCE is not vendored" >&2
fi

echo
echo "writing sha256sums.txt"
( cd "$OUT" && sha256sum *.tar.zst audio.cpp-source.zip > sha256sums.txt 2>/dev/null || true && cat sha256sums.txt )
