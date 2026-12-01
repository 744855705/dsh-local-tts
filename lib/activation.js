/**
 * One live activation: the shared engine, a preparer per voice, and the observation the settings page
 * redraws from.
 *
 * Kept apart from the plugin entry so the entry only decides when an activation starts and what it
 * releases, and apart from the controller so the Remote service stays a thin caller.
 */
import { join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { PROVIDERS, findProvider } from "./catalog.js";
import { resolveConfig } from "./config.js";
import { shownProviders } from "./device.js";
import { Engine } from "./engine.js";
import { Preparer } from "./preparer.js";
import { LocalProvider } from "./provider.js";
import { voiceCatalog } from "./status.js";
import { PACKAGE_ROOT } from "./package-root.js";
import { loadManifest } from "./runtime/assets.js";
import { findRuntimeSync } from "./runtime/build.js";
import { modelRoot } from "./runtime/prepare.js";
/**
 * The provider the speech service is speaking with right now.
 * @param ctx - plugin context.
 * @returns its id, or undefined when the service cannot say.
 */
function liveSelection(ctx) {
    try {
        const snapshot = ctx.get('textToSpeech')?.snapshot?.();
        const selected = snapshot?.selected;
        return typeof selected === 'string' && selected.length > 0 ? selected : undefined;
    }
    catch {
        // A service mid-restart is not an error the page should report; the fallback covers it.
        return undefined;
    }
}
/** Id our provider publishes when the speech service names none of ours. */
const FALLBACK_SLOT = 'dsh-local-tts';
/** File recording the model the user picked, so the choice survives a restart. */
function selectionFile(dataRoot) {
    return join(dataRoot, 'selection.json');
}
/**
 * The model picked last, when the file names one this machine still offers.
 * @param dataRoot - plugin data root.
 * @param specs - voices this activation offers.
 * @returns its id, or undefined when there is no usable record.
 */
async function readSelection(dataRoot, specs) {
    try {
        const parsed = JSON.parse(await readFile(selectionFile(dataRoot), 'utf8'));
        const id = parsed?.provider;
        return typeof id === 'string' && specs.some(spec => spec.id === id) ? id : undefined;
    }
    catch {
        return undefined;
    }
}
/**
 * Record the picked model.
 *
 * Kept beside the weights rather than in plugin config: a config write is reconciled by the Loader,
 * which would restart the speech service and this plugin on every switch.
 * @param dataRoot - plugin data root.
 * @param providerId - model that should speak next.
 * @returns after the file is written.
 */
async function writeSelection(dataRoot, providerId) {
    await mkdir(dataRoot, { recursive: true });
    await writeFile(selectionFile(dataRoot), JSON.stringify({ provider: providerId, selectedAt: Date.now() }), 'utf8');
}
import { listReferences } from "./voices.js";
/**
 * Read the reference recordings, treating an unreadable directory as empty.
 *
 * A missing or unreadable voices directory must not take the whole page down: the list of voices is
 * still useful, and the recording block simply shows nothing.
 */
async function references(dataRoot) {
    return await listReferences(dataRoot).catch(() => []);
}
/**
 * Build one activation: the shared engine, one preparer per voice, and the registrations.
 * @param input - context, configuration, device facts and the voices to register.
 * @returns the live object the disposer settles.
 */
export async function activate(input) {
    const { ctx, resolved, device, specs } = input;
    const manifest = loadManifest(PACKAGE_ROOT);
    const preparers = new Map();
    const listeners = new Set();
    const registered = new Set(specs.map(spec => spec.id));
    let referencesCache = await references(resolved.dataRoot);
    // The id the speech service looks for. Discovered once: its `defaultProvider` is ordinary config
    // and cannot change live, so our one provider answers to whatever it already names.
    const slot = liveSelection(ctx) ?? resolved.defaultProvider ?? FALLBACK_SLOT;
    let selectedId = await readSelection(resolved.dataRoot, specs)
        ?? (specs.some(spec => spec.id === resolved.defaultProvider) ? resolved.defaultProvider : specs[0]?.id ?? '');
    let active;
    let release;
    /**
     * Checkpoints the engine can serve.
     *
     * Derived from each preparer's own state rather than a second record of completed preparations:
     * `ready` already means `isInstalled()` returned true, so the page and the engine cannot disagree.
     * Tracking completions separately used to leave this empty after a restart, when every model was
     * already on disk and no preparation ran in this process.
     * @returns one server model per installed voice.
     */
    const installedModels = () => [...preparers.values()].flatMap((preparer) => {
        if (preparer.snapshot().phase !== 'ready')
            return [];
        const file = preparer.catalogue.files[0];
        if (file === undefined)
            return [];
        return [{
                id: preparer.id,
                spec: preparer.catalogue,
                path: join(modelRoot(resolved.dataRoot, preparer.catalogue.line), file.name),
            }];
    });
    const engine = new Engine({
        dataRoot: resolved.dataRoot,
        backend: device.backend,
        binary: runtimeBinary(resolved, device),
        models: installedModels,
        threads: resolved.synthesisThreads,
        idleTimeoutMs: resolved.idleTimeoutMs,
    });
    const notify = () => { for (const listener of listeners)
        listener(); };
    const states = () => new Map([...preparers].map(([id, preparer]) => [id, preparer.snapshot()]));
    const catalog = () => voiceCatalog({
        specs: PROVIDERS,
        device,
        states: states(),
        registered,
        references: referencesCache,
        // This activation's own selection: it is what the registered provider is serving.
        selected: selectedId,
    });
    const context = {
        dataRoot: resolved.dataRoot,
        baseUrl: resolved.releaseBaseUrl,
        manifest,
        backend: device.backend,
        downloadSegments: resolved.downloadSegments,
        buildJobs: resolved.buildJobs,
        buildWaitMs: resolved.buildWaitMs,
        downloadTimeoutMs: resolved.downloadTimeoutMs,
        offline: resolved.offline,
    };
    for (const spec of specs) {
        const preparer = new Preparer(spec, context);
        preparers.set(spec.id, preparer);
        preparer.subscribe(notify);
        // A machine that already holds the weights answers at once; one that does not shows an
        // uninstalled voice instead of failing on the first sentence.
        await preparer.inspect();
    }
    /**
     * Publish the selected model as the single provider the speech service talks to.
     *
     * Replacing the registration is what makes a switch instant: the service's `defaultProvider` names
     * `slot` either way, so nothing outside this plugin has to change.
     * @returns after the registration is in force.
     */
    const publishActive = async () => {
        const spec = specs.find(candidate => candidate.id === selectedId);
        const preparer = spec === undefined ? undefined : preparers.get(spec.id);
        if (spec === undefined || preparer === undefined)
            return;
        const provider = new LocalProvider(spec, {
            engine, preparer, dataRoot: resolved.dataRoot, id: slot,
            report: (message) => { ctx.logger.error(message); },
            references: async () => referencesCache,
        });
        await provider.refreshVoices(referencesCache);
        const previous = release;
        // Withdraw first: the registry refuses a second provider under an id it already holds.
        if (previous !== undefined)
            await previous();
        release = ctx.textToSpeech.register(provider);
        active = provider;
    };
    await publishActive();
    const follow = async function* (signal) {
        signal.throwIfAborted();
        yield catalog();
        for (;;) {
            await new Promise((resolve, reject) => {
                const done = () => {
                    listeners.delete(wake);
                    signal.removeEventListener('abort', abort);
                    resolve();
                };
                const wake = () => { done(); };
                const abort = () => { done(); reject(signal.reason instanceof Error ? signal.reason : new Error('dsh-local-tts observation cancelled')); };
                listeners.add(wake);
                if (signal.aborted)
                    abort();
                else
                    signal.addEventListener('abort', abort, { once: true });
            });
            signal.throwIfAborted();
            yield catalog();
        }
    };
    return {
        dataRoot: () => resolved.dataRoot,
        catalog,
        follow: (signal) => follow(signal),
        prepare: (providerId) => {
            const preparer = preparers.get(providerId);
            if (preparer === undefined)
                throw new Error(`dsh-local-tts does not offer ${providerId} on this machine`);
            preparer.prepare();
        },
        cancel: async (providerId) => {
            await preparers.get(providerId)?.cancel();
        },
        selectProvider: async (providerId) => {
            if (!specs.some(candidate => candidate.id === providerId)) {
                throw new Error(`dsh-local-tts does not offer ${providerId} on this machine`);
            }
            await writeSelection(resolved.dataRoot, providerId);
            selectedId = providerId;
            await publishActive();
            notify();
        },
        setVoice: async (voice) => {
            await ctx.textToSpeech.configure({ voice });
        },
        notify: async () => {
            referencesCache = await references(resolved.dataRoot);
            await active?.refreshVoices(referencesCache);
            notify();
        },
        dispose: async () => {
            listeners.clear();
            for (const preparer of preparers.values())
                await preparer.cancel();
            if (release !== undefined)
                await release().catch(() => { });
            release = undefined;
            active = undefined;
            await engine.stop();
        },
    };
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
function runtimeBinary(resolved, device) {
    return findRuntimeSync(resolved.dataRoot, device.backend)
        ?? join(resolved.dataRoot, 'runtime', `build-${device.backend}`, 'bin', 'audiocpp_server');
}
export { findProvider, shownProviders, resolveConfig };
