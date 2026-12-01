/**
 * One live activation: the shared engine, a preparer per voice, and the observation the settings page
 * redraws from.
 *
 * Kept apart from the plugin entry so the entry only decides when an activation starts and what it
 * releases, and apart from the controller so the Remote service stays a thin caller.
 */
import { join } from 'node:path';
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
    const providers = new Map();
    const listeners = new Set();
    const registered = new Set(specs.map(spec => spec.id));
    const installed = new Map();
    let referencesCache = await references(resolved.dataRoot);
    const engine = new Engine({
        dataRoot: resolved.dataRoot,
        backend: device.backend,
        binary: runtimeBinary(resolved, device),
        models: () => [...preparers.values()].flatMap((preparer) => {
            const path = installed.get(preparer.id);
            return path === undefined ? [] : [{ id: preparer.id, spec: preparer.catalogue, path }];
        }),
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
        selected: resolved.defaultProvider,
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
    const releases = [];
    for (const spec of specs) {
        const preparer = new Preparer(spec, context, {
            onReady: (weights) => { const first = weights[0]; if (first !== undefined)
                installed.set(spec.id, first); },
        });
        preparers.set(spec.id, preparer);
        preparer.subscribe(notify);
        const provider = new LocalProvider(spec, { engine, preparer, references: async () => referencesCache, dataRoot: resolved.dataRoot });
        await provider.refreshVoices(referencesCache);
        providers.set(spec.id, provider);
        releases.push(ctx.textToSpeech.register(provider));
        // A machine that already holds the weights answers at once; one that does not shows an
        // uninstalled voice instead of failing on the first sentence.
        await preparer.inspect();
    }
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
            // The read-aloud service reads `defaultProvider` from its own profile entry, so the switch is a
            // settings write on that entry rather than a method on the speech service, which has none.
            const settings = ctx.get('settings');
            if (settings === undefined)
                throw new Error('dsh-local-tts needs the settings service to switch voices');
            await settings.update('text-to-speech', { defaultProvider: providerId });
        },
        setVoice: async (voice) => {
            await ctx.textToSpeech.configure({ voice });
        },
        notify: async () => {
            referencesCache = await references(resolved.dataRoot);
            for (const provider of providers.values())
                await provider.refreshVoices(referencesCache);
            notify();
        },
        dispose: async () => {
            listeners.clear();
            for (const preparer of preparers.values())
                await preparer.cancel();
            await Promise.allSettled(releases.map(async (release) => { await release(); }));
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
