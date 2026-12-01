#!/usr/bin/env bash
# Compile the Host half: JavaScript beside the sources, declarations under lib/types.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf lib && mkdir -p lib/types
node ./node_modules/typescript/bin/tsc -p tsconfig.json --outDir lib --emitDeclarationOnly false
node ./node_modules/typescript/bin/tsc -p tsconfig.json --outDir lib/types --emitDeclarationOnly
echo 'built lib/'
