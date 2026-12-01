/**
 * The resident audio.cpp server, and the one place that turns a request into PCM.
 *
 * Every provider shares one process: a second copy would hold a second set of weights and a second
 * port for the same card. Which model is loaded is therefore a property of the request, not of the
 * process. The server loads weights lazily, so a newly prepared voice appears without a restart —
 * that is the one deterministic difference from how speech-multi runs llama.cpp, and it is what
 * makes "prepare two voices, use either one" work.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import type { ProviderSpec } from './catalog.ts'
import type { Backend } from './device.ts'

/** One checkpoint the server can load, addressed by the provider id that routes to it. */
export interface ServerModel {
  readonly id: string
  readonly spec: ProviderSpec
  /** Absolute path of the installed GGUF. */
  readonly path: string
}

/** What the server needs to start and to keep running. */
export interface EngineOptions {
  readonly dataRoot: string
  readonly binary: string
  /** Installed checkpoints, read at every start so a voice prepared later is served after a restart. */
  readonly models: () => readonly ServerModel[]
  readonly threads: number
  readonly idleTimeoutMs: number
  /** Grace period before a stuck process is forced down. */
  readonly graceMs?: number | undefined
}

/** A free loopback port; 0 asks the kernel for one. */
async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => {
        if (address !== null && typeof address === 'object') resolve(address.port)
        else reject(new Error('dsh-local-tts could not pick a port for the runtime'))
      })
    })
  })
}

/**
 * The server config for one process.
 *
 * One entry per registered provider rather than per model line: two precisions of one checkpoint are
 * two files, and the server takes them as two ids that different providers route to.
 * @param options - installed models and backend.
 * @param port - loopback port the process must bind; the server defaults to 8080 when it is absent,
 * which no caller here wants because the port is picked per launch.
 * @param backend - backend this process runs on; fixed for the process, so it is chosen per start.
 * @returns the JSON object written next to the runtime.
 */
export function serverConfig(options: EngineOptions, port: number, backend: Backend): Record<string, unknown> {
  return {
    host: '127.0.0.1',
    port,
    backend,
    threads: options.threads,
    lazy_load: true,
    max_loaded_models: 1,
    idle_unload_ms: options.idleTimeoutMs,
    ui: false,
    models: options.models().map(({ id, spec, path }) => ({
      id,
      family: spec.family,
      path,
      task: 'tts',
      mode: 'offline',
    })),
  }
}

/**
 * One resident runtime process.
 *
 * Started on first use and stopped with the plugin: a process left behind keeps the card and the
 * port, and the next activation would find neither.
 */
export class Engine {
  private child: ChildProcess | undefined
  private port: number | undefined
  private starting: Promise<void> | undefined
  private stopping: Promise<void> | undefined
  private readonly options: EngineOptions
  /** Ids the running process was configured with, so a later install can be noticed. */
  private readonly startedWith = new Set<string>()
  /**
   * Backend the running process was started with.
   *
   * The runtime fixes its backend for the whole process, so a CPU-native model and a GPU model
   * cannot share one: the process is replaced when the needed backend changes.
   */
  private backend: Backend | undefined

  constructor(options: EngineOptions) {
    this.options = options
  }

  /** Whether a server process is up. */
  get running(): boolean {
    return this.child !== undefined && this.child.exitCode === null
  }

  /** Loopback port the server listens on. */
  get portNumber(): number | undefined {
    return this.port
  }

  /**
   * Start the server if it is not already up.
   *
   * Concurrent callers join the same start: two providers asked for a reading at once must not race
   * to spawn two processes on one card.
   * @param options - restart when the set of installed checkpoints changed, so a newly prepared voice
   * is served without the user having to reload the plugin.
   * @returns after `/health` answers.
   */
  async start(options: { readonly backend: Backend, readonly restartIfModelsChanged?: boolean }): Promise<void> {
    if (this.running && this.port !== undefined) {
      const backendMatches = this.backend === options.backend
      if (backendMatches && (options.restartIfModelsChanged !== true || this.servesEveryModel())) return
      await this.stop()
    }
    if (this.starting === undefined) {
      this.starting = this.launch(options.backend).finally(() => { this.starting = undefined })
    }
    await this.starting
  }

  /** Whether the running process was started with every checkpoint that is installed now. */
  private servesEveryModel(): boolean {
    const wanted = this.options.models()
    return wanted.every(model => this.startedWith.has(model.id))
  }

  /** Spawn the process, wait for `/health`, and keep its log for diagnostics. */
  private async launch(backend: Backend): Promise<void> {
    const models = this.options.models()
    // The server refuses a config without a models array, so an install with nothing prepared yet
    // must not be started at all: the provider that got here would fail on the first request anyway.
    if (models.length === 0) throw new Error('dsh-local-tts has no installed voice to run yet')
    const root = join(this.options.dataRoot, 'runtime')
    await mkdir(root, { recursive: true })
    const port = await freePort()
    const configPath = join(root, `server-${port}.json`)
    await writeFile(configPath, JSON.stringify(serverConfig(this.options, port, backend), null, 2))
    const log = createWriteStream(join(root, `server-${port}.log`), { flags: 'a' })
    const child = spawn(this.options.binary, ['--config', configPath, '--no-ui'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    })
    child.stdout?.pipe(log)
    child.stderr?.pipe(log)
    this.child = child
    this.port = port
    this.backend = backend
    this.startedWith.clear()
    for (const model of models) this.startedWith.add(model.id)
    const failed = new Promise<never>((_resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (code) => reject(new Error(`dsh-local-tts runtime exited with code ${code ?? 'null'} before answering`)))
    })
    try {
      await Promise.race([this.waitHealthy(), failed])
    } catch (error) {
      await this.stop()
      throw error
    }
  }

  /** Poll `/health` until the server answers or the deadline passes. */
  private async waitHealthy(): Promise<void> {
    const port = this.port
    if (port === undefined) throw new Error('dsh-local-tts runtime has no port')
    const deadline = Date.now() + 60_000
    for (;;) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/health`)
        if (response.ok) return
      } catch {
        // The socket refuses until the server has bound; that is a normal step, not a failure.
      }
      if (Date.now() > deadline) throw new Error('dsh-local-tts runtime did not become healthy within 60s')
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }

  /**
   * Speak one text and stream the audio back.
   *
   * The endpoint returns a WAV body, so the 44-byte header is skipped before the first sample is
   * forwarded; the caller re-frames the rest. A body that arrives without the header is forwarded
   * unchanged, because a proxy may have stripped it.
   * @param modelId - server id of the provider's checkpoint.
   * @param input - text and voice.
   * @param signal - caller cancellation, which also ends the request.
   * @returns raw 16-bit PCM at the model's sample rate, in arbitrary chunks.
   */
  async *synthesize(modelId: string, input: {
    readonly text: string
    readonly voice: string
    /** Reference recording the cloning models speak with. */
    readonly referenceAudio?: string
    /** Words spoken in the reference recording; the Base family needs them. */
    readonly referenceText?: string
  }, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    const port = this.port
    if (port === undefined) throw new Error('dsh-local-tts runtime is not running')
    const response = await fetch(`http://127.0.0.1:${port}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: modelId,
        input: input.text,
        voice: input.voice,
        ...(input.referenceAudio === undefined ? {} : { voice_ref: input.referenceAudio }),
        ...(input.referenceText === undefined || input.referenceText === '' ? {} : { reference_text: input.referenceText }),
      }),
      signal,
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`dsh-local-tts runtime answered ${response.status}: ${detail.slice(0, 300)}`)
    }
    if (response.body === null) throw new Error('dsh-local-tts runtime returned no audio')
    let pending = new Uint8Array(0)
    let headerSeen = false
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      if (headerSeen) {
        yield chunk
        continue
      }
      pending = concat(pending, chunk)
      if (pending.byteLength < 44) continue
      headerSeen = true
      const wav = pending[0] === 0x52 && pending[1] === 0x49 && pending[2] === 0x46 && pending[3] === 0x46
      yield wav ? pending.subarray(44) : pending
      pending = new Uint8Array(0)
    }
    // A body shorter than one header is either an empty answer or already raw samples.
    if (!headerSeen && pending.byteLength > 0) yield pending
  }

  /**
   * Stop the process and release the card.
   *
   * Terminates politely first: audio.cpp frees its device buffers on SIGTERM, and a forced kill
   * leaves the driver to reclaim them on its own schedule.
   */
  async stop(): Promise<void> {
    if (this.stopping !== undefined) return await this.stopping
    const child = this.child
    this.child = undefined
    this.port = undefined
    if (child === undefined || child.exitCode !== null || child.signalCode !== null) return
    // Header-first: the resolver is assigned before the signal is sent, so a process that exits
    // synchronously cannot leave this promise pending.
    this.stopping = new Promise<void>((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL') }, this.options.graceMs ?? 5_000)
      child.once('exit', () => { clearTimeout(timer); resolve() })
      child.kill('SIGTERM')
    }).finally(() => { this.stopping = undefined })
    await this.stopping
  }
}

/**
 * Concatenate two byte arrays.
 * @param left - first part.
 * @param right - second part.
 * @returns the joined array.
 */
function concat(left: Uint8Array, right: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(left.byteLength + right.byteLength))
  out.set(left, 0)
  out.set(right, left.byteLength)
  return out
}