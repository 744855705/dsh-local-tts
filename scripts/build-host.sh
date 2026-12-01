#!/usr/bin/env bash
# Compile the Host half: flat JavaScript into lib/, declarations beside the sources.
#
# The Typert artifacts are generated against a DSH release elsewhere and are never touched here.
set -euo pipefail
cd "$(dirname "$0")/.."
TSC="${TSC:-node ./node_modules/typescript/bin/tsc}"
rm -rf lib && mkdir -p lib
# --composite false is required: the harness base config turns composite on, and a composite
# project refuses to emit without declarations.
$TSC -p tsconfig.json --noEmit false --composite false --declaration false --declarationMap false --sourceMap false --outDir lib --rootDir src
echo 'built lib/'
