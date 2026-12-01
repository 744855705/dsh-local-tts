#!/usr/bin/env bash
# Compile the Host half: flat JavaScript into lib/, declarations beside the sources.
#
# The Typert artifacts under lib/ are generated against a DSH release elsewhere and are not
# produced here. They are removed from the directory only to be re-copied by the caller, so this
# script never deletes them: a rebuild once wiped them and the loss went unnoticed until install.
set -euo pipefail
cd "$(dirname "$0")/.."
TSC="${TSC:-node ./node_modules/typescript/bin/tsc}"
mkdir -p lib
# --composite false is required: the harness base config turns composite on, and a composite
# project refuses to emit without declarations.
$TSC -p tsconfig.json --noEmit false --composite false --declaration false --declarationMap false --sourceMap false --outDir lib --rootDir src
echo 'built lib/'
