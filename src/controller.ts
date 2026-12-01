/**
 * What the settings page calls: the catalogue, preparation, the selection, and reference recordings.
 *
 * The service owns no session and appends no event. Every method either returns the observation the
 * page redraws from or a value it needs, and a failure is thrown as an Error whose message the page
 * shows verbatim — the Host has the only view of why a download or a recording was refused.
 */
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Context } from '@deepseek-ai/cordis'
import { isProviderId } from './catalog.ts'
import type { Activation } from './activation.ts'
import {
  normaliseRecording, removeReference, saveReference, validateName, type ReferenceVoice,
} from './voices.ts'
import type { VoiceCatalogView } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Settings surface for the local speech voices. */
    localTts: LocalTtsController
  }
}

/** Largest recording accepted from the browser; thirty seconds of 24 kHz stereo PCM fits easily. */
const MAX_UPLOAD_BYTES = 32 * 1024 * 1024

/**
 * Read the activation the Host registered.
 *
 * The controller is constructed before the asynchronous activation finishes, so every method reads
 * through this so that a call arriving early fails with a sentence rather than a TypeError.
 */
function requireActivation(activation: () => Activation | undefined): Activation {
  const current = activation()
  if (current === undefined) throw new Error('dsh-local-tts has not finished starting yet; try again in a moment')
  return current
}

/** Where the catalogue and the operations behind it live. */
export interface ControllerDeps {
  /** The activation in force, or undefined while the plugin is starting or stopped. */
  readonly activation: () => Activation | undefined
  /** Reject a provider id the catalogue does not know. */
  readonly known: (id: string) => boolean
}

/** One Remote service the settings page mounts. */
export default class LocalTtsController extends TypertRemoteService {
  static inject = ['typert']

  constructor(ctx: Context, private readonly deps: ControllerDeps) {
    super(ctx, 'localTts', { namespace: 'localTts' })
  }

  /**
   * Read the whole catalogue without changing anything.
   * @returns device facts, every voice, and the stored recordings.
   */
  @Remote
  catalog(): VoiceCatalogView {
    return requireActivation(this.deps.activation).catalog()
  }

  /**
   * Follow the catalogue while preparations run.
   * @param signal - Client observation lifetime.
   * @returns the current catalogue, then one per change.
   */
  @Remote({ mode: 'stream' })
  async *follow(signal: AbortSignal): AsyncIterable<VoiceCatalogView> {
    const activation = requireActivation(this.deps.activation)
    let last = ''
    for await (const view of activation.follow(signal)) {
      const key = JSON.stringify(view)
      if (key === last) continue
      last = key
      yield view
    }
  }

  /**
   * Start or join the preparation of one voice.
   * @param providerId - voice to install.
   * @returns after the task started; progress arrives through {@link follow}.
   */
  @Remote
  prepare(providerId: string): void {
    const activation = requireActivation(this.deps.activation)
    if (!this.deps.known(providerId)) throw new Error(`dsh-local-tts does not know the voice ${providerId}`)
    activation.prepare(providerId)
  }

  /**
   * Cancel a running preparation.
   * @param providerId - voice whose task to stop.
   * @returns after the task settled.
   */
  @Remote
  async cancelPreparation(providerId: string): Promise<void> {
    await requireActivation(this.deps.activation).cancel(providerId)
  }

  /**
   * Choose the voice the read-aloud UI reads with.
   * @param providerId - one of the voices {@link catalog} reports as runnable.
   */
  @Remote
  async selectProvider(providerId: string): Promise<void> {
    const activation = requireActivation(this.deps.activation)
    if (!isProviderId(providerId)) throw new Error(`dsh-local-tts does not know the voice ${providerId}`)
    await activation.selectProvider(providerId)
  }

  /**
   * Choose the default voice id for the selected provider.
   * @param voice - a built-in voice id, or `clone:<name>` for a stored recording.
   */
  @Remote
  async setVoice(voice: string): Promise<void> {
    await requireActivation(this.deps.activation).setVoice(voice)
  }

  /**
   * Store a reference recording the cloning models speak with.
   * @param name - the name the user gave it.
   * @param wavBase64 - the recording, as the browser read it.
   * @param transcript - the words spoken in it; required by the models that clone.
   * @returns the stored recording.
   */
  @Remote
  async saveReference(name: string, wavBase64: string, transcript: string): Promise<ReferenceVoice> {
    const activation = requireActivation(this.deps.activation)
    const valid = validateName(name)
    const bytes = Buffer.from(wavBase64, 'base64')
    if (bytes.byteLength === 0) throw new Error('dsh-local-tts received an empty recording')
    if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new Error('dsh-local-tts keeps recordings under 32 MB')
    const recording = normaliseRecording(new Uint8Array(bytes))
    const saved = await saveReference(activation.dataRoot(), valid, recording, transcript)
    await activation.notify()
    return saved
  }

  /**
   * Delete one reference recording.
   * @param name - its name.
   */
  @Remote
  async removeReference(name: string): Promise<void> {
    const activation = requireActivation(this.deps.activation)
    await removeReference(activation.dataRoot(), validateName(name))
    await activation.notify()
  }
}