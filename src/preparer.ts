/**
 * One provider's preparation: what it is doing, who is waiting, and what went wrong.
 *
 * The ordering lives here rather than in the provider because it is the same for every one of them:
 * the weights are downloaded and verified first, and only then is the shared runtime ensured. Doing
 * it the other way round would leave the machine compiling while the link sat idle, and two
 * providers preparing together would compile twice — the download is the long pole, so it goes
 * first and the lock is held only for the part that must not repeat.
 */
import { join } from 'node:path'
import type { ProviderSpec } from './catalog.ts'
import type { Backend } from './device.ts'
import type { PrepareStep, PrepareState } from './types.ts'
import type { AssetManifest } from './runtime/assets.ts'
import { ensureRuntime } from './runtime/build.ts'
import { acquire, isInstalled, modelRoot, type AcquireProgress } from './runtime/prepare.ts'

/** Everything a preparer needs that does not differ per provider. */
export interface PrepareContext {
  readonly dataRoot: string
  readonly baseUrl: string
  readonly manifest: AssetManifest
  readonly backend: Backend
  readonly downloadSegments: number
  readonly buildJobs: number
  readonly buildWaitMs: number
  readonly downloadTimeoutMs: number
  /** Archives are already on disk; nothing is fetched. */
  readonly offline: boolean
}

/** What the owner is told when a preparation finishes. */
export interface PrepareSink {
  /**
   * Called once the weights are on disk and the runtime exists.
   *
   * Optional on purpose: a caller that reads readiness from {@link snapshot} needs no notice, and a
   * required hook invites a second, drifting record of what is installed.
   */
  readonly onReady?: ((weights: readonly string[]) => void) | undefined
}

const STEPS: readonly PrepareStep[] = [
  { kind: 'check', status: 'pending' },
  { kind: 'model', status: 'pending' },
  { kind: 'verify', status: 'pending' },
  { kind: 'load', status: 'pending' },
]

/** States a running preparation can be in; `startedAt` is stamped by the publisher. */
type ActiveState =
  | {
    readonly phase: 'checking' | 'verifying' | 'loading'
    readonly step?: PrepareStep['kind']
    readonly steps: readonly PrepareStep[]
    readonly note?: string
  }
  | {
    readonly phase: 'downloading'
    readonly step?: PrepareStep['kind']
    readonly steps: readonly PrepareStep[]
    readonly resource: string
    readonly completedBytes: number
    readonly totalBytes: number
  }

/**
 * Runs one provider's preparation exactly once at a time.
 *
 * `prepare()` joins a task already in flight instead of starting a second one, which is what makes a
 * settings page that re-renders cheap and a provider prepared from two places harmless.
 */
export class Preparer {
  private state: PrepareState = { phase: 'unprepared', steps: STEPS.map(step => ({ ...step })) }
  private readonly listeners = new Set<() => void>()
  private task: { readonly abort: AbortController; readonly promise: Promise<void> } | undefined

  constructor(private readonly spec: ProviderSpec, private readonly context: PrepareContext,
    private readonly sink: PrepareSink = {}) {}

  /** Provider id this preparer installs. */
  get id(): string {
    return this.spec.id
  }

  /** Catalogue entry this preparer installs. */
  get catalogue(): ProviderSpec {
    return this.spec
  }

  /** Latest state; a new object per change so observers can compare by identity. */
  snapshot(): PrepareState {
    return this.state
  }

  /**
   * Watch for state changes.
   * @param listener - invalidation callback.
   * @returns disposer.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Re-derive readiness from the disk without downloading anything.
   *
   * Runs at activation so a machine that already holds the weights shows them as installed before
   * anybody presses a button.
   * @returns after the state is published.
   */
  async inspect(): Promise<void> {
    if (this.task !== undefined) return
    const ready = await isInstalled(modelRoot(this.context.dataRoot, this.spec.line), this.spec)
    this.publish(ready
      ? { phase: 'ready', steps: STEPS.map(step => ({ ...step, status: 'complete' })) }
      : { phase: 'unprepared', steps: STEPS.map(step => ({ ...step, status: step.kind === 'check' ? 'complete' : 'pending' })) })
  }

  /**
   * Start or join the current preparation.
   *
   * The weights and the runtime are prepared *together*: they share no file and neither can start
   * until its own bytes arrive, so running them in sequence would idle the network behind the
   * compiler and the compiler behind the network. Both must finish before the provider answers —
   * a provider that reported ready with no server behind it would fail on the first sentence.
   */
  prepare(): void {
    if (this.task !== undefined) return
    if (this.state.phase === 'ready') return
    const abort = new AbortController()
    const promise = this.run(abort.signal).finally(() => { this.task = undefined })
    this.task = { abort, promise }
    void promise.catch(() => {})
  }

  /** Cancel the running preparation and wait for it to settle. */
  async cancel(): Promise<void> {
    const task = this.task
    if (task === undefined) return
    task.abort.abort(new Error('dsh-local-tts preparation cancelled'))
    await task.promise.catch(() => {})
  }

  private async run(signal: AbortSignal): Promise<void> {
    // One controller for the pair: whichever half fails first aborts the other, so a dead compile
    // does not leave a gigabyte download running for a provider nobody will install.
    const cancel = new AbortController()
    const linked = AbortSignal.any([signal, cancel.signal])
    const track = new Map<PrepareStep['kind'], PrepareStep>(STEPS.map(step => [step.kind, { ...step }]))
    let phaseStartedAt = Date.now()
    let lastPhase = ''
    const render = (): void => {
      const state = this.view(track)
      if (state.phase !== lastPhase) { lastPhase = state.phase; phaseStartedAt = Date.now() }
      this.publish(state.phase === 'downloading' ? state : { ...state, startedAt: phaseStartedAt })
    }
    const put = (step: PrepareStep): void => { track.set(step.kind, step); render() }
    const fail = (error: unknown): never => {
      cancel.abort(error instanceof Error ? error : new Error(String(error)))
      throw error
    }
    try {
      put({ kind: 'check', status: 'complete' })
      put({ kind: 'model', status: 'running' })
      put({ kind: 'load', status: 'running' })
      let root: string | undefined
      const weightsTask = acquire({
        spec: this.spec,
        dataRoot: this.context.dataRoot,
        baseUrl: this.context.baseUrl,
        manifest: this.context.manifest,
        downloadSegments: this.context.downloadSegments,
        downloadTimeoutMs: this.context.downloadTimeoutMs,
        offline: this.context.offline,
        signal: linked,
        onProgress: (progress: AcquireProgress) => { this.reportAcquire(progress, put) },
      }).then((value) => {
        root = value
        put({ kind: 'model', status: 'complete' })
        put({ kind: 'verify', status: 'complete' })
      }, fail)
      const runtimeTask = ensureRuntime({
        dataRoot: this.context.dataRoot,
        baseUrl: this.context.baseUrl,
        manifest: this.context.manifest,
        backend: this.context.backend,
        jobs: this.context.buildJobs,
        downloadSegments: this.context.downloadSegments,
        waitMs: this.context.buildWaitMs,
        signal: linked,
        onStep: (step) => { put({ kind: 'load', status: 'running', note: step }) },
        onBytes: (progress) => {
          put({ kind: 'load', status: 'running', completedBytes: progress.completedBytes,
            ...(progress.totalBytes === undefined ? {} : { totalBytes: progress.totalBytes }) })
        },
      }).then(() => { put({ kind: 'load', status: 'complete' }) }, fail)
      await Promise.all([weightsTask, runtimeTask])
      if (root === undefined) return
      const weights = this.spec.files.map(file => join(root as string, file.name))
      this.sink.onReady?.(weights)
      this.publish({ phase: 'ready', steps: STEPS.map(step => ({ ...step, status: 'complete' })) })
    } catch (error) {
      if (signal.aborted) {
        this.publish({ phase: 'cancelled', steps: STEPS.map(step => ({ ...step, status: 'cancelled' })) })
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      this.publish({ phase: 'failed', message, steps: STEPS.map(step => ({ ...step, status: 'failed' })) })
    }
  }

  /**
   * Compose the public state from both tracks.
   *
   * With two downloads in flight there is no single phase that describes the row, so the phase is
   * the most informative active one and the per-step bytes carry the real progress.
   * @param track - current step states keyed by kind.
   * @returns the state to publish.
   */
  private view(track: Map<PrepareStep['kind'], PrepareStep>): ActiveState {
    const steps = (['check', 'model', 'verify', 'load'] as const).map(kind => track.get(kind) as PrepareStep)
    const model = track.get('model') as PrepareStep
    const verify = track.get('verify') as PrepareStep
    const load = track.get('load') as PrepareStep
    if (model.status === 'running' && model.totalBytes !== undefined) {
      return {
        phase: 'downloading', step: 'model', resource: this.spec.label,
        completedBytes: model.completedBytes ?? 0, totalBytes: model.totalBytes, steps,
      }
    }
    if (verify.status === 'running') return { phase: 'verifying', step: 'verify', steps }
    if (load.status === 'running') {
      return { phase: 'loading', step: 'load', steps,
        ...(load.note === undefined ? {} : { note: load.note }) }
    }
    return { phase: 'checking', step: 'check', steps }
  }

  /** Map a download report onto the model track. */
  private reportAcquire(progress: AcquireProgress, put: (step: PrepareStep) => void): void {
    if (progress.phase === 'download') {
      put({ kind: 'model', status: 'running', completedBytes: progress.completedBytes,
        ...(progress.totalBytes === undefined ? {} : { totalBytes: progress.totalBytes }) })
      return
    }
    if (progress.phase === 'extract') put({ kind: 'verify', status: 'running' })
  }

  private publish(state: PrepareState): void {
    this.state = state
    for (const listener of this.listeners) listener()
  }
}