var __runInitializers = (this && this.__runInitializers) || function (thisArg, initializers, value) {
    var useValue = arguments.length > 2;
    for (var i = 0; i < initializers.length; i++) {
        value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
    }
    return useValue ? value : void 0;
};
var __esDecorate = (this && this.__esDecorate) || function (ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
    function accept(f) { if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected"); return f; }
    var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
    var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
    var _, done = false;
    for (var i = decorators.length - 1; i >= 0; i--) {
        var context = {};
        for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
        for (var p in contextIn.access) context.access[p] = contextIn.access[p];
        context.addInitializer = function (f) { if (done) throw new TypeError("Cannot add initializers after decoration has completed"); extraInitializers.push(accept(f || null)); };
        var result = (0, decorators[i])(kind === "accessor" ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
        if (kind === "accessor") {
            if (result === void 0) continue;
            if (result === null || typeof result !== "object") throw new TypeError("Object expected");
            if (_ = accept(result.get)) descriptor.get = _;
            if (_ = accept(result.set)) descriptor.set = _;
            if (_ = accept(result.init)) initializers.unshift(_);
        }
        else if (_ = accept(result)) {
            if (kind === "field") initializers.unshift(_);
            else descriptor[key] = _;
        }
    }
    if (target) Object.defineProperty(target, contextIn.name, descriptor);
    done = true;
};
/**
 * What the settings page calls: the catalogue, preparation, the selection, and reference recordings.
 *
 * The service owns no session and appends no event. Every method either returns the observation the
 * page redraws from or a value it needs, and a failure is thrown as an Error whose message the page
 * shows verbatim — the Host has the only view of why a download or a recording was refused.
 */
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { isProviderId } from "./catalog.js";
import { normaliseRecording, removeReference, saveReference, validateName, } from "./voices.js";
/** Largest recording accepted from the browser; thirty seconds of 24 kHz stereo PCM fits easily. */
const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;
/**
 * Read the activation the Host registered.
 *
 * The controller is constructed before the asynchronous activation finishes, so every method reads
 * through this so that a call arriving early fails with a sentence rather than a TypeError.
 */
function requireActivation(activation) {
    const current = activation();
    if (current === undefined)
        throw new Error('dsh-local-tts has not finished starting yet; try again in a moment');
    return current;
}
let LocalTtsController = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _catalog_decorators;
    let _follow_decorators;
    let _prepare_decorators;
    let _cancelPreparation_decorators;
    let _selectProvider_decorators;
    let _setVoice_decorators;
    let _saveReference_decorators;
    let _removeReference_decorators;
    return class LocalTtsController extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _catalog_decorators = [Remote];
            _follow_decorators = [Remote({ mode: 'stream' })];
            _prepare_decorators = [Remote];
            _cancelPreparation_decorators = [Remote];
            _selectProvider_decorators = [Remote];
            _setVoice_decorators = [Remote];
            _saveReference_decorators = [Remote];
            _removeReference_decorators = [Remote];
            __esDecorate(this, null, _catalog_decorators, { kind: "method", name: "catalog", static: false, private: false, access: { has: obj => "catalog" in obj, get: obj => obj.catalog }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _follow_decorators, { kind: "method", name: "follow", static: false, private: false, access: { has: obj => "follow" in obj, get: obj => obj.follow }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _prepare_decorators, { kind: "method", name: "prepare", static: false, private: false, access: { has: obj => "prepare" in obj, get: obj => obj.prepare }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _cancelPreparation_decorators, { kind: "method", name: "cancelPreparation", static: false, private: false, access: { has: obj => "cancelPreparation" in obj, get: obj => obj.cancelPreparation }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _selectProvider_decorators, { kind: "method", name: "selectProvider", static: false, private: false, access: { has: obj => "selectProvider" in obj, get: obj => obj.selectProvider }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _setVoice_decorators, { kind: "method", name: "setVoice", static: false, private: false, access: { has: obj => "setVoice" in obj, get: obj => obj.setVoice }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _saveReference_decorators, { kind: "method", name: "saveReference", static: false, private: false, access: { has: obj => "saveReference" in obj, get: obj => obj.saveReference }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _removeReference_decorators, { kind: "method", name: "removeReference", static: false, private: false, access: { has: obj => "removeReference" in obj, get: obj => obj.removeReference }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        deps = __runInitializers(this, _instanceExtraInitializers);
        static inject = ['typert'];
        constructor(ctx, deps) {
            super(ctx, 'localTts', { namespace: 'localTts' });
            this.deps = deps;
        }
        /**
         * Read the whole catalogue without changing anything.
         * @returns device facts, every voice, and the stored recordings.
         */
        catalog() {
            return requireActivation(this.deps.activation).catalog();
        }
        /**
         * Follow the catalogue while preparations run.
         * @param signal - Client observation lifetime.
         * @returns the current catalogue, then one per change.
         */
        async *follow(signal) {
            const activation = requireActivation(this.deps.activation);
            let last = '';
            for await (const view of activation.follow(signal)) {
                const key = JSON.stringify(view);
                if (key === last)
                    continue;
                last = key;
                yield view;
            }
        }
        /**
         * Start or join the preparation of one voice.
         * @param providerId - voice to install.
         * @returns after the task started; progress arrives through {@link follow}.
         */
        prepare(providerId) {
            const activation = requireActivation(this.deps.activation);
            if (!this.deps.known(providerId))
                throw new Error(`dsh-local-tts does not know the voice ${providerId}`);
            activation.prepare(providerId);
        }
        /**
         * Cancel a running preparation.
         * @param providerId - voice whose task to stop.
         * @returns after the task settled.
         */
        async cancelPreparation(providerId) {
            await requireActivation(this.deps.activation).cancel(providerId);
        }
        /**
         * Choose the voice the read-aloud UI reads with.
         * @param providerId - one of the voices {@link catalog} reports as runnable.
         */
        async selectProvider(providerId) {
            const activation = requireActivation(this.deps.activation);
            if (!isProviderId(providerId))
                throw new Error(`dsh-local-tts does not know the voice ${providerId}`);
            await activation.selectProvider(providerId);
        }
        /**
         * Choose the default voice id for the selected provider.
         * @param voice - a built-in voice id, or `clone:<name>` for a stored recording.
         */
        async setVoice(voice) {
            await requireActivation(this.deps.activation).setVoice(voice);
        }
        /**
         * Store a reference recording the cloning models speak with.
         * @param name - the name the user gave it.
         * @param wavBase64 - the recording, as the browser read it.
         * @param transcript - the words spoken in it; required by the models that clone.
         * @returns the stored recording.
         */
        async saveReference(name, wavBase64, transcript) {
            const activation = requireActivation(this.deps.activation);
            const valid = validateName(name);
            const bytes = Buffer.from(wavBase64, 'base64');
            if (bytes.byteLength === 0)
                throw new Error('dsh-local-tts received an empty recording');
            if (bytes.byteLength > MAX_UPLOAD_BYTES)
                throw new Error('dsh-local-tts keeps recordings under 32 MB');
            const recording = normaliseRecording(new Uint8Array(bytes));
            const saved = await saveReference(activation.dataRoot(), valid, recording, transcript);
            await activation.notify();
            return saved;
        }
        /**
         * Delete one reference recording.
         * @param name - its name.
         */
        async removeReference(name) {
            const activation = requireActivation(this.deps.activation);
            await removeReference(activation.dataRoot(), validateName(name));
            await activation.notify();
        }
    };
})();
/** One Remote service the settings page mounts. */
export default LocalTtsController;
