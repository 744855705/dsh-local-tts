/**
 * One registered synthesizer: what it looks like on the outside, and how a text becomes audio.
 *
 * A provider owns nothing shared. The engine, the compiled runtime and the weights on disk all belong
 * to the plugin, so a provider is a thin adapter from the DSH contract onto a server it does not
 * manage — which is what lets several providers run beside each other without a second compile or a
 * second process.
 */
import { SpeechSynthesisError } from '@deepseek-ai/dsh-text-to-speech';
import { availabilityOf } from "./availability.js";
import { CLONE_PREFIX, cloneName, loadReference } from "./voices.js";
/**
 * The voices a provider offers right now.
 *
 * Built-in voices always exist; a reference recording becomes `clone:<name>` only for a model that can
 * use one, which is what makes the choice appear and disappear with the selected model.
 * @param spec - catalogue entry.
 * @param recordings - stored recordings.
 * @returns the voice ids in menu order.
 */
export async function offeredVoices(spec, recordings) {
    if (!spec.clone)
        return spec.voices;
    return [...spec.voices, ...recordings.map(recording => `${CLONE_PREFIX}${recording.name}`)];
}
/** One selectable voice backed by the shared audio.cpp runtime. */
export class LocalProvider {
    spec;
    deps;
    info;
    cached;
    /** Availability derived from the preparer, so a finished install becomes usable without a reload. */
    availability = {
        snapshot: () => availabilityOf(this.deps.preparer.snapshot()),
        subscribe: (listener) => this.deps.preparer.subscribe(listener),
    };
    constructor(spec, deps) {
        this.spec = spec;
        this.deps = deps;
        this.info = {
            id: (deps.id ?? spec.id),
            name: spec.label,
            // Host-local on purpose: the read-aloud UI answers "who pays for this voice" from it.
            location: 'host-local',
            audio: { encoding: 'pcm-s16le', sampleRate: spec.sampleRate },
            maxCharacters: spec.maxCharacters,
            voices: spec.voices,
        };
    }
    /**
     * Refresh the voice list from the stored recordings.
     *
     * The registry publishes `info.voices` once, so a recording added later is offered by replacing the
     * list the adapter reports: the property is writable for that reason alone.
     * @param recordings - recordings currently stored.
     */
    async refreshVoices(recordings) {
        if (!this.spec.clone)
            return;
        const next = await offeredVoices(this.spec, recordings);
        this.cached = next;
        this.info.voices = next;
    }
    /** Voices as published, including any reference recording added since registration. */
    get voices() {
        return this.cached ?? this.spec.voices;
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
    async *synthesize(input, signal) {
        signal.throwIfAborted();
        if (this.deps.preparer.snapshot().phase !== 'ready') {
            this.deps.report?.(`dsh-local-tts: refusing to speak ${this.spec.id}, it is not installed`);
            throw new SpeechSynthesisError('service-unavailable', `dsh-local-tts voice ${this.spec.id} is not installed`);
        }
        const name = cloneName(input.voice);
        const reference = name === undefined ? undefined : await loadReference(this.deps.dataRoot, name);
        const voice = reference === undefined ? input.voice : this.spec.voices[0] ?? input.voice;
        try {
            await this.deps.engine.start({
                backend: this.spec.device === 'cpu' ? 'cpu' : this.deps.backend,
                restartIfModelsChanged: true,
            });
            yield* this.deps.engine.synthesize(this.spec.id, {
                text: input.text,
                voice,
                ...(reference === undefined ? {} : { referenceAudio: reference.audio, referenceText: reference.transcript }),
            }, signal);
        }
        catch (error) {
            signal.throwIfAborted();
            if (error instanceof SpeechSynthesisError)
                throw error;
            const reason = error instanceof Error ? error.message : String(error);
            // The read-aloud UI shows one localized sentence for every failure, so the real cause has to
            // reach the Host log or it is lost.
            this.deps.report?.(`dsh-local-tts: ${this.spec.id} could not speak: ${reason}`);
            const rejected = /unknown .* voice id|no such voice|unsupported voice/iu.test(reason);
            throw new SpeechSynthesisError(rejected ? 'text-rejected' : 'service-error', `dsh-local-tts could not speak this text: ${reason}`, { cause: error });
        }
    }
}
