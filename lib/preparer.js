/**
 * One provider's preparation: what it is doing, who is waiting, and what went wrong.
 *
 * The ordering lives here rather than in the provider because it is the same for every one of them:
 * the weights are downloaded and verified first, and only then is the shared runtime ensured. Doing
 * it the other way round would leave the machine compiling while the link sat idle, and two
 * providers preparing together would compile twice — the download is the long pole, so it goes
 * first and the lock is held only for the part that must not repeat.
 */
import { join } from 'node:path';
import { ensureRuntime } from "./runtime/build.js";
import { acquire, isInstalled, modelRoot } from "./runtime/prepare.js";
const STEPS = [
    { kind: 'check', status: 'pending' },
    { kind: 'model', status: 'pending' },
    { kind: 'verify', status: 'pending' },
    { kind: 'load', status: 'pending' },
];
/**
 * Runs one provider's preparation exactly once at a time.
 *
 * `prepare()` joins a task already in flight instead of starting a second one, which is what makes a
 * settings page that re-renders cheap and a provider prepared from two places harmless.
 */
export class Preparer {
    spec;
    context;
    sink;
    state = { phase: 'unprepared', steps: STEPS.map(step => ({ ...step })) };
    listeners = new Set();
    task;
    constructor(spec, context, sink = {}) {
        this.spec = spec;
        this.context = context;
        this.sink = sink;
    }
    /** Provider id this preparer installs. */
    get id() {
        return this.spec.id;
    }
    /** Catalogue entry this preparer installs. */
    get catalogue() {
        return this.spec;
    }
    /** Latest state; a new object per change so observers can compare by identity. */
    snapshot() {
        return this.state;
    }
    /**
     * Watch for state changes.
     * @param listener - invalidation callback.
     * @returns disposer.
     */
    subscribe(listener) {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }
    /**
     * Re-derive readiness from the disk without downloading anything.
     *
     * Runs at activation so a machine that already holds the weights shows them as installed before
     * anybody presses a button.
     * @returns after the state is published.
     */
    async inspect() {
        if (this.task !== undefined)
            return;
        const ready = await isInstalled(modelRoot(this.context.dataRoot, this.spec.line), this.spec);
        this.publish(ready
            ? { phase: 'ready', steps: STEPS.map(step => ({ ...step, status: 'complete' })) }
            : { phase: 'unprepared', steps: STEPS.map(step => ({ ...step, status: step.kind === 'check' ? 'complete' : 'pending' })) });
    }
    /**
     * Start or join the current preparation.
     *
     * The weights and the runtime are prepared *together*: they share no file and neither can start
     * until its own bytes arrive, so running them in sequence would idle the network behind the
     * compiler and the compiler behind the network. Both must finish before the provider answers —
     * a provider that reported ready with no server behind it would fail on the first sentence.
     */
    prepare() {
        if (this.task !== undefined)
            return;
        if (this.state.phase === 'ready')
            return;
        const abort = new AbortController();
        const promise = this.run(abort.signal).finally(() => { this.task = undefined; });
        this.task = { abort, promise };
        void promise.catch(() => { });
    }
    /** Cancel the running preparation and wait for it to settle. */
    async cancel() {
        const task = this.task;
        if (task === undefined)
            return;
        task.abort.abort(new Error('dsh-local-tts preparation cancelled'));
        await task.promise.catch(() => { });
    }
    async run(signal) {
        // One controller for the pair: whichever half fails first aborts the other, so a dead compile
        // does not leave a gigabyte download running for a provider nobody will install.
        const cancel = new AbortController();
        const linked = AbortSignal.any([signal, cancel.signal]);
        const track = new Map(STEPS.map(step => [step.kind, { ...step }]));
        let phaseStartedAt = Date.now();
        let lastPhase = '';
        const render = () => {
            const state = this.view(track);
            if (state.phase !== lastPhase) {
                lastPhase = state.phase;
                phaseStartedAt = Date.now();
            }
            this.publish(state.phase === 'downloading' ? state : { ...state, startedAt: phaseStartedAt });
        };
        const put = (step) => { track.set(step.kind, step); render(); };
        const fail = (error) => {
            cancel.abort(error instanceof Error ? error : new Error(String(error)));
            throw error;
        };
        try {
            put({ kind: 'check', status: 'complete' });
            put({ kind: 'model', status: 'running' });
            put({ kind: 'load', status: 'running' });
            let root;
            const weightsTask = acquire({
                spec: this.spec,
                dataRoot: this.context.dataRoot,
                baseUrl: this.context.baseUrl,
                manifest: this.context.manifest,
                downloadSegments: this.context.downloadSegments,
                downloadTimeoutMs: this.context.downloadTimeoutMs,
                offline: this.context.offline,
                signal: linked,
                onProgress: (progress) => { this.reportAcquire(progress, put); },
            }).then((value) => {
                root = value;
                put({ kind: 'model', status: 'complete' });
                put({ kind: 'verify', status: 'complete' });
            }, fail);
            const runtimeTask = ensureRuntime({
                dataRoot: this.context.dataRoot,
                baseUrl: this.context.baseUrl,
                manifest: this.context.manifest,
                backend: this.context.backend,
                jobs: this.context.buildJobs,
                downloadSegments: this.context.downloadSegments,
                waitMs: this.context.buildWaitMs,
                signal: linked,
                onStep: (step) => { put({ kind: 'load', status: 'running', note: step }); },
                onBytes: (progress) => {
                    put({ kind: 'load', status: 'running', completedBytes: progress.completedBytes,
                        ...(progress.totalBytes === undefined ? {} : { totalBytes: progress.totalBytes }) });
                },
            }).then(() => { put({ kind: 'load', status: 'complete' }); }, fail);
            await Promise.all([weightsTask, runtimeTask]);
            if (root === undefined)
                return;
            const weights = this.spec.files.map(file => join(root, file.name));
            this.sink.onReady?.(weights);
            this.publish({ phase: 'ready', steps: STEPS.map(step => ({ ...step, status: 'complete' })) });
        }
        catch (error) {
            if (signal.aborted) {
                this.publish({ phase: 'cancelled', steps: STEPS.map(step => ({ ...step, status: 'cancelled' })) });
                return;
            }
            const message = error instanceof Error ? error.message : String(error);
            this.publish({ phase: 'failed', message, steps: STEPS.map(step => ({ ...step, status: 'failed' })) });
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
    view(track) {
        const steps = ['check', 'model', 'verify', 'load'].map(kind => track.get(kind));
        const model = track.get('model');
        const verify = track.get('verify');
        const load = track.get('load');
        if (model.status === 'running' && model.totalBytes !== undefined) {
            return {
                phase: 'downloading', step: 'model', resource: this.spec.label,
                completedBytes: model.completedBytes ?? 0, totalBytes: model.totalBytes, steps,
            };
        }
        if (verify.status === 'running')
            return { phase: 'verifying', step: 'verify', steps };
        if (load.status === 'running') {
            return { phase: 'loading', step: 'load', steps,
                ...(load.note === undefined ? {} : { note: load.note }) };
        }
        return { phase: 'checking', step: 'check', steps };
    }
    /** Map a download report onto the model track. */
    reportAcquire(progress, put) {
        if (progress.phase === 'download') {
            put({ kind: 'model', status: 'running', completedBytes: progress.completedBytes,
                ...(progress.totalBytes === undefined ? {} : { totalBytes: progress.totalBytes }) });
            return;
        }
        if (progress.phase === 'extract')
            put({ kind: 'verify', status: 'running' });
    }
    publish(state) {
        this.state = state;
        for (const listener of this.listeners)
            listener();
    }
}
