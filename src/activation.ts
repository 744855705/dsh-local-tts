/**
 * One live activation: the shared engine, a preparer per voice, and the observation the settings page
 * redraws from.
 *
 * Kept apart from the plugin entry so the entry only decides when an activation starts and what it
 * releases, and apart from the controller so the Remote service stays a thin caller.
 */
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { PROVIDERS, findProvider, type ProviderSpec } from './catalog.ts'
import { resolveConfig, type ResolvedConfig } from './config.ts'
import { shownProviders, type DeviceProfile } from './device.ts'
import { Engine, type ServerModel } from './engine.ts'
import { Preparer, type PrepareContext } from './preparer.ts'
import { LocalProvider } from './provider.ts'
import { voiceCatalog } from './status.ts'
import type { PrepareState, ReferenceVoice, VoiceCatalogView } from './types.ts'
import { PACKAGE_ROOT } from './package-root.ts'
import { loadManifest } from './runtime/assets.ts'
import { findRuntimeSync } from './runtime/build.ts'
import { modelRoot } from './runtime/prepare.ts'

/**
 * The provider the speech service is speaking with right now.
 * @param ctx - plugin context.
 * @returns its id, or undefined when the service cannot say.
 */
function liveSelection(ctx: Context): string | undefined {
  try {
    const snapshot = (ctx.get('textToSpeech') as { snapshot?: () => { selected?: unknown } } | undefined)?.snapshot?.()
    const selected = snapshot?.selected
    return typeof selected === 'string' && selected.length > 0 ? selected : undefined
  } catch {
    // A service mid-restart is not an error the page should report; the fallback covers it.
    return undefined
  }
}

/**
 * Serializes provider switches: two quick clicks must not interleave their profile writes, and a
 * failed write must not block the ones behind it. Same discipline as the default-model selection.
 */
let switches: Promise<void> = Promise.resolve()

/**
 * Point the speech service at one provider.
 *
 * `defaultProvider` is ordinary configuration, not a live field: `settings.update` refuses it
 * ("is not volatile") because the framework only hot-applies fields declared volatile. Changing it
 * is therefore a profile write plus the Loader reconciliation that follows — the same path the
 * default-model selection takes.
 * @param ctx - plugin context carrying the config editor.
 * @param providerId - provider that should speak next.
 * @returns after the write and reconciliation settle.
 */
async function switchDefaultProvider(ctx: Context, providerId: string): Promise<void> {
  const editor = ctx.get('configEditor')
  if (editor === undefined) throw new Error('dsh-local-tts needs an editable profile to switch voices')
  const entry = editor.entries().find((row: { options: { id: string } }) => row.options.id === 'text-to-speech')
  if (entry === undefined) throw new Error('dsh-local-tts cannot switch voices: no text-to-speech entry in this profile')
  await editor.edit(entry, (current: Record<string, unknown>) => ({ ...current, defaultProvider: providerId }))
}
import { listReferences } from './voices.ts'

/** Everything one activation owns, so the disposer can settle exactly what it started. */
export interface Activation {
  /** Absolute directory holding weights, compiled runtime and recordings. */
  readonly dataRoot: () => string
  /** Read the catalogue now. */
  readonly catalog: () => VoiceCatalogView
  /**
   * Observe the catalogue.
   * @param signal - observer lifetime.
   * @returns the current catalogue, then one per change.
   */
  readonly follow: (signal: AbortSignal) => AsyncIterable<VoiceCatalogView>
  /** Start or join one voice's preparation. */
  readonly prepare: (providerId: string) => void
  /** Cancel one voice's preparation and wait for it to settle. */
  readonly cancel: (providerId: string) => Promise<void>
  /** Choose the voice the read-aloud UI reads with. */
  readonly selectProvider: (providerId: string) => Promise<void>
  /** Choose the default voice id for the selected provider. */
  readonly setVoice: (voice: string) => Promise<void>
  /** Tell observers something changed that no preparer reported. */
  /** Re-read the stored recordings and tell observers. */
  readonly notify: () => Promise<void>
  /** Stop the engine and release every registration. */
  readonly dispose: () => Promise<void>
}

/** Inputs for one activation. */
export interface ActivationInput {
  readonly ctx: Context
  readonly resolved: ResolvedConfig
  readonly device: DeviceProfile
  readonly specs: readonly ProviderSpec[]
}

/**
 * Read the reference recordings, treating an unreadable directory as empty.
 *
 * A missing or unreadable voices directory must not take the whole page down: the list of voices is
 * still useful, and the recording block simply shows nothing.
 */
async function references(dataRoot: string): Promise<ReferenceVoice[]> {
  return await listReferences(dataRoot).catch(() => [])
}

/**
 * Build one activation: the shared engine, one preparer per voice, and the registrations.
 * @param input - context, configuration, device facts and the voices to register.
 * @returns the live object the disposer settles.
 */
export async function activate(input: ActivationInput): Promise<Activation> {
  const { ctx, resolved, device, specs } = input
  const manifest = loadManifest(PACKAGE_ROOT)
  const preparers = new Map<string, Preparer>()
  const providers = new Map<string, LocalProvider>()
  const listeners = new Set<() => void>()
  const registered: ReadonlySet<string> = new Set(specs.map(spec => spec.id))
  let referencesCache: ReferenceVoice[] = await references(resolved.dataRoot)

  /**
   * Checkpoints the engine can serve.
   *
   * Derived from each preparer's own state rather than a second record of completed preparations:
   * `ready` already means `isInstalled()` returned true, so the page and the engine cannot disagree.
   * Tracking completions separately used to leave this empty after a restart, when every model was
   * already on disk and no preparation ran in this process.
   * @returns one server model per installed voice.
   */
  const installedModels = (): ServerModel[] => [...preparers.values()].flatMap((preparer) => {
    if (preparer.snapshot().phase !== 'ready') return []
    const file = preparer.catalogue.files[0]
    if (file === undefined) return []
    return [{
      id: preparer.id,
      spec: preparer.catalogue,
      path: join(modelRoot(resolved.dataRoot, preparer.catalogue.line), file.name),
    }]
  })

  const engine = new Engine({
    dataRoot: resolved.dataRoot,
    backend: device.backend,
    binary: runtimeBinary(resolved, device),
    models: installedModels,
    threads: resolved.synthesisThreads,
    idleTimeoutMs: resolved.idleTimeoutMs,
  })
  const notify = (): void => { for (const listener of listeners) listener() }
  const states = (): Map<string, PrepareState> =>
    new Map([...preparers].map(([id, preparer]) => [id, preparer.snapshot()]))
  const catalog = (): VoiceCatalogView => voiceCatalog({
    specs: PROVIDERS,
    device,
    states: states(),
    registered,
    references: referencesCache,
    // Read the live selection: after a switch the config this activation resolved from is stale,
    // and the page must mark the provider that actually speaks.
    selected: liveSelection(ctx) ?? resolved.defaultProvider,
  })

  const context: PrepareContext = {
    dataRoot: resolved.dataRoot,
    baseUrl: resolved.releaseBaseUrl,
    manifest,
    backend: device.backend,
    downloadSegments: resolved.downloadSegments,
    buildJobs: resolved.buildJobs,
    buildWaitMs: resolved.buildWaitMs,
    downloadTimeoutMs: resolved.downloadTimeoutMs,
    offline: resolved.offline,
  }
  const releases: (() => Promise<void>)[] = []
  for (const spec of specs) {
    const preparer = new Preparer(spec, context)
    preparers.set(spec.id, preparer)
    preparer.subscribe(notify)
    const provider = new LocalProvider(spec, { engine, preparer, references: async () => referencesCache, dataRoot: resolved.dataRoot })
    await provider.refreshVoices(referencesCache)
    providers.set(spec.id, provider)
    releases.push(ctx.textToSpeech.register(provider))
    // A machine that already holds the weights answers at once; one that does not shows an
    // uninstalled voice instead of failing on the first sentence.
    await preparer.inspect()
  }

  const follow = async function* (signal: AbortSignal): AsyncIterable<VoiceCatalogView> {
    signal.throwIfAborted()
    yield catalog()
    for (;;) {
      await new Promise<void>((resolve, reject) => {
        const done = (): void => {
          listeners.delete(wake)
          signal.removeEventListener('abort', abort)
          resolve()
        }
        const wake = (): void => { done() }
        const abort = (): void => { done(); reject(signal.reason instanceof Error ? signal.reason : new Error('dsh-local-tts observation cancelled')) }
        listeners.add(wake)
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
      })
      signal.throwIfAborted()
      yield catalog()
    }
  }

  return {
    dataRoot: () => resolved.dataRoot,
    catalog,
    follow: (signal) => follow(signal),
    prepare: (providerId) => {
      const preparer = preparers.get(providerId)
      if (preparer === undefined) throw new Error(`dsh-local-tts does not offer ${providerId} on this machine`)
      preparer.prepare()
    },
    cancel: async (providerId) => {
      await preparers.get(providerId)?.cancel()
    },
    selectProvider: async (providerId) => {
      // The speech service owns no runtime switch for its provider — it exposes only the volatile
      // voice — so the choice has to be written where it is read from.
      const pending = switches.then(async () => { await switchDefaultProvider(ctx, providerId) })
      switches = pending.catch(() => {})
      await pending
    },
    setVoice: async (voice) => {
      await ctx.textToSpeech.configure({ voice })
    },
    notify: async () => {
      referencesCache = await references(resolved.dataRoot)
      for (const provider of providers.values()) await provider.refreshVoices(referencesCache)
      notify()
    },
    dispose: async () => {
      listeners.clear()
      for (const preparer of preparers.values()) await preparer.cancel()
      await Promise.allSettled(releases.map(async release => { await release() }))
      await engine.stop()
    },
  }
}

/**
 * The compiled server this machine will run.
 *
 * Absent before the first preparation: the path is still returned so the engine can report a readable
 * failure if a voice is somehow ready with no binary behind it.
 * @param resolved - configuration.
 * @param device - what the machine offers.
 * @returns the binary path.
 */
function runtimeBinary(resolved: ResolvedConfig, device: DeviceProfile): string {
  return findRuntimeSync(resolved.dataRoot, device.backend)
    ?? join(resolved.dataRoot, 'runtime', `build-${device.backend}`, 'bin', 'audiocpp_server')
}

export { findProvider, shownProviders, resolveConfig }