/** Deployment configuration and the one explicit resolve step. */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import z from '@deepseek-ai/schemastery';
import { isProviderId } from "./catalog.js";
import { MAX_TIMER_DELAY_MS } from "./deadlines.js";
/** Release channel the publisher fills in once the archives exist. */
export const DEFAULT_RELEASE_BASE_URL = 'https://github.com/744855705/dsh-local-tts/releases/download/models-v1';
/** Expand a leading `~` against the operating-system home. */
function expandHome(value, home) {
    if (value === '~')
        return home;
    if (value.startsWith('~/') || value.startsWith('~\\'))
        return join(home, value.slice(2));
    return value;
}
/**
 * Cache root shared by every profile: `$DSH_HOME`, otherwise `~/.dsh`.
 * @param env - environment to read.
 * @param home - operating-system home.
 * @returns the absolute harness home.
 */
export function defaultHarnessHome(env = process.env, home = homedir()) {
    const configured = env.DSH_HOME?.trim();
    return resolve(configured === undefined || configured.length === 0 ? join(home, '.dsh') : expandHome(configured, home));
}
/**
 * Model and runtime cache, outside the profile so a profile refresh cannot remove it.
 * @param env - environment to read.
 * @param home - operating-system home.
 * @returns the absolute data root.
 */
export function defaultDataRoot(env = process.env, home = homedir()) {
    return join(defaultHarnessHome(env, home), 'local-tts');
}
/** Validate deployment-varying choices at plugin activation. */
export const Config = z.object({
    providers: z.array(z.string()).default([]),
    defaultProvider: z.string().default('local-qwen3-tts-0.6b-f16'),
    dataRoot: z.string().default(defaultDataRoot()),
    releaseBaseUrl: z.string().default(DEFAULT_RELEASE_BASE_URL),
    vramOverrideBytes: z.natural().default(0),
    downloadSegments: z.natural().min(1).max(16).default(8),
    buildJobs: z.natural().min(1).max(64).default(8),
    downloadTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(60 * 60 * 1000),
    offline: z.boolean().default(false),
    buildWaitMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(45 * 60 * 1000),
    idleTimeoutMs: z.natural().min(0).max(MAX_TIMER_DELAY_MS).default(2 * 60 * 60 * 1000),
    synthesisTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(120_000),
    synthesisThreads: z.natural().min(1).max(64).default(4),
});
/**
 * Normalise the raw configuration and brand the provider ids.
 * @param config - parsed plugin configuration.
 * @returns the facts every request uses.
 */
export function resolveConfig(config) {
    const unknown = config.providers.filter(id => !isProviderId(id));
    if (unknown.length > 0)
        throw new Error(`dsh-local-tts does not know the provider(s): ${unknown.join(', ')}`);
    const defaultProvider = isProviderId(config.defaultProvider) ? config.defaultProvider : 'local-qwen3-tts-0.6b-f16';
    return {
        ...config,
        dataRoot: resolve(expandHome(config.dataRoot, homedir())),
        providers: config.providers,
        defaultProvider,
    };
}
