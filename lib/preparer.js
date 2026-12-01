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
    constructor(spec, context, sink) {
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
     * The weights are acquired before the runtime is ensured, and the runtime is ensured before the
     * provider starts answering: a provider that reports ready with no server behind it would fail on
     * the first sentence.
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
        try {
            this.publish({ phase: 'checking', step: 'check', startedAt: Date.now(), steps: STEPS.map(step => ({ ...step, status: step.kind === 'check' ? 'running' : 'pending' })) });
            const root = await acquire({
                spec: this.spec,
                dataRoot: this.context.dataRoot,
                baseUrl: this.context.baseUrl,
                manifest: this.context.manifest,
                downloadSegments: this.context.downloadSegments,
                downloadTimeoutMs: this.context.downloadTimeoutMs,
                offline: this.context.offline,
                signal,
                onProgress: (progress) => { this.reportAcquire(progress); },
            });
            this.publish({ phase: 'verifying', step: 'verify', startedAt: Date.now(), steps: this.steps('load') });
            const weights = this.spec.files.map(file => join(root, file.name));
            this.publish({ phase: 'loading', step: 'load', startedAt: Date.now(), steps: this.steps() });
            await ensureRuntime({
                dataRoot: this.context.dataRoot,
                baseUrl: this.context.baseUrl,
                manifest: this.context.manifest,
                backend: this.context.backend,
                jobs: this.context.buildJobs,
                downloadSegments: this.context.downloadSegments,
                waitMs: this.context.buildWaitMs,
                signal,
                onStep: (step) => { this.publish({ phase: 'loading', step: 'load', startedAt: Date.now(), steps: this.steps(), note: step }); },
            });
            this.sink.onReady(weights);
            this.publish({ phase: 'ready', steps: this.steps() });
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
    /** Steps with everything before `current` complete. */
    steps(current = 'load') {
        const order = ['check', 'model', 'verify', 'load'];
        const at = order.indexOf(current);
        return STEPS.map((step) => {
            const index = order.indexOf(step.kind);
            return { ...step, status: index < at ? 'complete' : index === at ? 'running' : 'pending' };
        });
    }
    /** Map a download report onto the public state. */
    reportAcquire(progress) {
        if (progress.phase === 'download') {
            this.publish({
                phase: 'downloading', step: 'model', resource: this.spec.label,
                completedBytes: progress.completedBytes,
                ...(progress.totalBytes === undefined ? {} : { totalBytes: progress.totalBytes }),
                steps: this.steps('model'),
            });
            return;
        }
        if (progress.phase === 'extract') {
            this.publish({ phase: 'extracting', step: 'model', startedAt: Date.now(), steps: this.steps('verify') });
        }
    }
    publish(state) {
        this.state = state;
        for (const listener of this.listeners)
            listener();
    }
}
