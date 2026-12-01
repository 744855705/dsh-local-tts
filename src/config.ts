/** Deployment configuration and the one explicit resolve step. */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { isProviderId, type ProviderId } from './catalog.ts'
import { MAX_TIMER_DELAY_MS } from './deadlines.ts'

/** Release channel the publisher fills in once the archives exist. */
export const DEFAULT_RELEASE_BASE_URL = 'https://github.com/744855705/dsh-local-tts/releases/download/models-v1'

/** Expand a leading `~` against the operating-system home. */
function expandHome(value: string, home: string): string {
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(home, value.slice(2))
  return value
}

/**
 * Cache root shared by every profile: `$DSH_HOME`, otherwise `~/.dsh`.
 * @param env - environment to read.
 * @param home - operating-system home.
 * @returns the absolute harness home.
 */
export function defaultHarnessHome(env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
  const configured = env.DSH_HOME?.trim()
  return resolve(configured === undefined || configured.length === 0 ? join(home, '.dsh') : expandHome(configured, home))
}

/**
 * Model and runtime cache, outside the profile so a profile refresh cannot remove it.
 * @param env - environment to read.
 * @param home - operating-system home.
 * @returns the absolute data root.
 */
export function defaultDataRoot(env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
  return join(defaultHarnessHome(env, home), 'local-tts')
}

/** Runtime settings. */
export interface Config {
  /**
   * Providers to register, in registration order.
   *
   * Every id is still filtered by {@link shownProviders}: listing a provider this machine cannot
   * run does not make it appear.
   */
  providers: string[]
  /** Provider that reads a reply when the user has not chosen another one. */
  defaultProvider: string
  /** Absolute directory holding the weights, the compiled runtime and the build lock. */
  dataRoot: string
  /** Release base URL serving `runtime/assets.json` archives. */
  releaseBaseUrl: string
  /** Device memory to assume instead of the probed figure; 0 uses the probe. */
  vramOverrideBytes: number
  /** Parallel range requests per archive; 1 downloads in a single stream. */
  downloadSegments: number
  /** Compiler processes for the shared runtime build. */
  buildJobs: number
  /** Deadline for one download, from first byte to last. */
  downloadTimeoutMs: number
  /**
   * Set when the archives are already on disk, so this machine needs no release yet.
   *
   * This is how a machine that got its weights by other means, or a bundle tested before its first
   * release exists, runs without a published manifest; otherwise `releaseBaseUrl` stays a placeholder
   * and every download is refused rather than pulled from somewhere nobody vouched for.
   */
  offline: boolean
  /**
   * Longest wait for another process that is already compiling the runtime.
   *
   * The build is shared on purpose: a second provider preparing at the same time must not start a
   * second compile, and it must not fail either, so it waits for the one in flight.
   */
  buildWaitMs: number
  /** Idle period before a resident model releases its memory; zero keeps it warm. */
  idleTimeoutMs: number
  /** Bound on one synthesis request, from submission to last byte. */
  synthesisTimeoutMs: number
  /** Threads the audio.cpp server is allowed; the model, not the CPU, is what saturates first. */
  synthesisThreads: number
}

/** Validated configuration; the only shape the rest of the plugin reads. */
export interface ResolvedConfig extends Config {
  readonly providers: ProviderId[]
  readonly defaultProvider: ProviderId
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
})

/**
 * Normalise the raw configuration and brand the provider ids.
 * @param config - parsed plugin configuration.
 * @returns the facts every request uses.
 */
export function resolveConfig(config: Config): ResolvedConfig {
  const unknown = config.providers.filter(id => !isProviderId(id))
  if (unknown.length > 0) throw new Error(`dsh-local-tts does not know the provider(s): ${unknown.join(', ')}`)
  const defaultProvider = isProviderId(config.defaultProvider) ? config.defaultProvider : 'local-qwen3-tts-0.6b-f16'
  return {
    ...config,
    dataRoot: resolve(expandHome(config.dataRoot, homedir())),
    providers: config.providers as ProviderId[],
    defaultProvider,
  }
}