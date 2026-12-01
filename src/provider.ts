/**
 * One registered synthesizer: what it looks like on the outside, and how a text becomes audio.
 *
 * A provider owns nothing shared. The engine, the compiled runtime and the weights on disk all belong
 * to the plugin, so a provider is a thin adapter from the DSH contract onto a server it does not
 * manage — which is what lets several providers run beside each other without a second compile or a
 * second process.
 */
import { SpeechSynthesisError } from '@deepseek-ai/dsh-text-to-speech'
import type { SynthesisAvailability, SynthesisProvider, SynthesisProviderInfo } from '@deepseek-ai/dsh-text-to-speech/types'
import type { ProviderSpec } from './catalog.ts'
import type { Backend } from './device.ts'
import type { Engine } from './engine.ts'
import type { Preparer } from './preparer.ts'
import { availabilityOf } from './availability.ts'
import { CLONE_PREFIX, cloneName, loadReference, type ReferenceVoice } from './voices.ts'

/** Facts shared by every provider of one plugin instance. */
export interface ProviderDeps {
  readonly engine: Engine
  readonly preparer: Preparer
  /** Reference recordings currently stored. */
  readonly references: () => Promise<readonly ReferenceVoice[]>
  /** Plugin data root, which holds the recordings. */
  readonly dataRoot: string
  /**
   * Backend this machine's compiled runtime targets.
   *
   * A checkpoint declared `cpu` runs on the CPU backend instead: audio.cpp fixes its backend for the
   * whole process, and the CPU-native families refuse a device backend outright.
   */
  readonly backend: Backend
  /**
   * Id this provider publishes, when it must answer to a fixed name.
   *
   * The speech service's `defaultProvider` is ordinary configuration and cannot change live, so the
   * plugin publishes one provider under that name and moves it between checkpoints instead.
   */
  readonly id?: string | undefined
  /** Reports a failure the synthesis contract can only classify, not explain. */
  readonly report?: ((message: string) => void) | undefined
}

/**
 * The voices a provider offers right now.
 *
 * Built-in voices always exist; a reference recording becomes `clone:<name>` only for a model that can
 * use one, which is what makes the choice appear and disappear with the selected model.
 * @param spec - catalogue entry.
 * @param recordings - stored recordings.
 * @returns the voice ids in menu order.
 */
export async function offeredVoices(spec: ProviderSpec, recordings: readonly ReferenceVoice[]): Promise<readonly string[]> {
  if (!spec.clone) return spec.voices
  return [...spec.voices, ...recordings.map(recording => `${CLONE_PREFIX}${recording.name}`)]
}

/** One selectable voice backed by the shared audio.cpp runtime. */
export class LocalProvider implements SynthesisProvider {
  readonly info: SynthesisProviderInfo
  private cached: readonly string[] | undefined

  /** Availability derived from the preparer, so a finished install becomes usable without a reload. */
  readonly availability = {
    snapshot: (): SynthesisAvailability => availabilityOf(this.deps.preparer.snapshot()),
    subscribe: (listener: () => void): (() => void) => this.deps.preparer.subscribe(listener),
  }

  constructor(private readonly spec: ProviderSpec, private readonly deps: ProviderDeps) {
    this.info = {
      id: (deps.id ?? spec.id) as never,
      name: spec.label,
      // Host-local on purpose: the read-aloud UI answers "who pays for this voice" from it.
      location: 'host-local',
      audio: { encoding: 'pcm-s16le', sampleRate: spec.sampleRate },
      maxCharacters: spec.maxCharacters,
      voices: spec.voices,
    }
  }

  /**
   * Refresh the voice list from the stored recordings.
   *
   * The registry publishes `info.voices` once, so a recording added later is offered by replacing the
   * list the adapter reports: the property is writable for that reason alone.
   * @param recordings - recordings currently stored.
   */
  async refreshVoices(recordings: readonly ReferenceVoice[]): Promise<void> {
    if (!this.spec.clone) return
    const next = await offeredVoices(this.spec, recordings)
    this.cached = next
    ;(this.info as { voices: readonly string[] }).voices = next
  }

  /** Voices as published, including any reference recording added since registration. */
  get voices(): readonly string[] {
    return this.cached ?? this.spec.voices
  }

  /**
   * Speak one text.
   *
   * Every failure but cancellation is classified, because the read-aloud UI localizes on the class and
   * not on a message: an uninstalled voice is `service-unavailable`, a text or voice the model refuses
   * is `text-rejected`, and anything the server reported is `service-error`.
   * @param input - text and one of `info.voices`.
   * @param signal - caller cancellation, which also ends the request.
   * @returns PCM bytes in playback order.
   */
  async *synthesize(input: { readonly text: string; readonly voice: string }, signal: AbortSignal): AsyncGenerator<Uint8Array> {
    signal.throwIfAborted()
    if (this.deps.preparer.snapshot().phase !== 'ready') {
      this.deps.report?.(`dsh-local-tts: refusing to speak ${this.spec.id}, it is not installed`)
      throw new SpeechSynthesisError('service-unavailable', `dsh-local-tts voice ${this.spec.id} is not installed`)
    }
    const name = cloneName(input.voice)
    const reference = name === undefined ? undefined : await loadReference(this.deps.dataRoot, name)
    const voice = reference === undefined ? input.voice : this.spec.voices[0] ?? input.voice
    try {
      await this.deps.engine.start({
        backend: this.spec.device === 'cpu' ? 'cpu' : this.deps.backend,
        restartIfModelsChanged: true,
      })
      yield* this.deps.engine.synthesize(this.spec.id, {
        text: input.text,
        voice,
        ...(reference === undefined ? {} : { referenceAudio: reference.audio, referenceText: reference.transcript }),
      }, signal)
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof SpeechSynthesisError) throw error
      const reason = error instanceof Error ? error.message : String(error)
      // The read-aloud UI shows one localized sentence for every failure, so the real cause has to
      // reach the Host log or it is lost.
      this.deps.report?.(`dsh-local-tts: ${this.spec.id} could not speak: ${reason}`)
      const rejected = /unknown .* voice id|no such voice|unsupported voice/iu.test(reason)
      throw new SpeechSynthesisError(rejected ? 'text-rejected' : 'service-error',
        `dsh-local-tts could not speak this text: ${reason}`, { cause: error })
    }
  }
}
