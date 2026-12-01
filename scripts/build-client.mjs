#!/usr/bin/env node
/**
 * Build the browser artifact from src/client into client/client.js.
 *
 * The page talks to the Host through a generated Remote contribution, and a contribution reaches the
 * browser only inside a bundle: the module table resolves whole packages, not their `/remote`
 * subpaths, so the descriptors are compiled in rather than required at run time. The output keeps the
 * loader's shape, `window.__ModuleLoader__.load({ id, factory })`, so react and the client platform
 * packages stay shared with the rest of the page.
 *
 * The artifact is committed: installing this package runs no bundler, so what ships is what
 * `npm run build:client` produced here.
 */
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
/** Package root: the directory holding package.json and src/. */
const HERE = dirname(SCRIPT_DIR)
const MANIFEST = JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8'))
/** Modules the page already has; anything else is compiled into this bundle. */
const EXTERNALS = ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client']

/**
 * Find a build tool in this checkout or the harness checkout above it.
 * @param name - module specifier.
 * @returns absolute path of the resolved module.
 */
function resolveTool(name) {
  const bases = [
    ...(process.env.DSH_CHECKOUT === undefined ? [] : [process.env.DSH_CHECKOUT]),
    HERE, dirname(HERE), dirname(dirname(HERE)), process.cwd(),
  ]
  for (const base of bases) {
    try {
      return createRequire(join(base, 'noop.js')).resolve(name)
    } catch { /* keep looking */ }
    // The harness keeps its bundlers inside the package manager's store, reachable through its own
    // manifest rather than through a flat node_modules entry.
    try {
      return createRequire(createRequire(join(base, 'noop.js')).resolve('tsdown/package.json')).resolve(name)
    } catch { /* keep looking */ }
  }
  console.error(`[dsh-local-tts] cannot resolve ${name}; set DSH_CHECKOUT to a harness checkout containing it`)
  process.exit(1)
}

/**
 * Bundle the client source and wrap it in the loader registration.
 * @returns after writing client/client.js.
 */
async function main() {
  const { rolldown } = await import(pathToFileURL(resolveTool('rolldown')).href)
  const bundle = await rolldown({
    input: join(HERE, 'src/client/index.ts'),
    external: EXTERNALS,
    // The generated contribution is an artifact on disk, not a package entry, so it is mapped
    // absolutely: resolution must not depend on which node_modules the build happens to see.
    resolve: {
      alias: {
        'dsh-local-tts-remote': join(HERE, 'lib/typert.remote-client.js'),
        '@deepseek-ai/dsh-typert-protocol/remote-info': resolveTool('@deepseek-ai/dsh-typert-protocol/remote-info'),
      },
    },
    logLevel: 'warn',
  })
  const generated = await bundle.generate({ format: 'cjs', exports: 'named' })
  const chunk = generated.output.find(item => item.type === 'chunk')
  if (chunk === undefined) throw new Error('rolldown produced no chunk')
  await bundle.close()
  // Stamp the DSH release the artifact was built against: a client bundle is bound to one
  // harness version, so the page can say which one it came from.
  const stamp = { dsh: MANIFEST.dshLocalTts?.dshVersion ?? null, builtAt: new Date().toISOString() }
  const code = [
    'window.__ModuleLoader__.load({',
    `  id: ${JSON.stringify(MANIFEST.name)},`,
    '  factory(require) {',
    '    var module = { exports: {} };',
    '    var exports = module.exports;',
    `    var __build = ${JSON.stringify(stamp)};`,
    chunk.code,
    '    module.exports.__build = __build;',
    '    return module.exports;',
    '  },',
    '});',
    '',
  ].join('\n')
  const out = join(HERE, 'client/client.js')
  writeFileSync(out, code)
  console.log(`[dsh-local-tts] ${statSync(out).size} bytes → client/client.js`)
}

await main()