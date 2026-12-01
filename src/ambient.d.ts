// Local stand-ins for the packages only the Harness provides.
//
// A build outside a harness checkout cannot see @deepseek-ai packages, and installing the harness
// there would put its whole dependency tree beside the plugin. The declarations below describe only
// the surfaces this package calls, and tsc never resolves anything else through it.
declare module '@deepseek-ai/cordis' {
  /** One configurable plugin row in the active profile. */
  export interface ConfigEntry {
    readonly options: { readonly id: string }
  }
  /**
   * Persistent profile configuration.
   *
   * `edit` writes ordinary fields and lets the Loader reconcile the plugin; it is the only way to
   * change a field that is not declared volatile.
   */
  export interface ConfigEditor {
    entries(): readonly ConfigEntry[]
    edit(entry: ConfigEntry, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>): Promise<void>
  }
  /** Live settings, restricted to fields the schema declares volatile. */
  export interface Settings {
    update(namespace: string, patch: object, expectedRevision?: number): Promise<void>
  }
  export interface Context {
    readonly logger: { info(message: string): void; warn(message: string): void; error(message: string): void }
    readonly textToSpeech: { register(provider: unknown): () => Promise<void>; configure(patch: { readonly voice: string }): Promise<void> }
    get(name: 'configEditor'): ConfigEditor | undefined
    get(name: 'settings'): Settings | undefined
    get(name: string): unknown
    effect(execute: () => unknown, label?: string): unknown
  }
}

declare module '@deepseek-ai/dsh-text-to-speech' {
  export class SpeechSynthesisError extends Error {
    constructor(code: string, message: string, options?: { readonly cause?: unknown })
  }
}

declare module '@deepseek-ai/dsh-text-to-speech/types' {
  export interface SynthesisProviderInfo {
    readonly id: unknown
    readonly name: string
    readonly location: 'host-local' | 'cloud'
    readonly audio: { readonly encoding: 'pcm-s16le'; readonly sampleRate: number }
    readonly maxCharacters: number
    readonly voices: readonly string[]
  }
  export type SynthesisAvailability =
    | { readonly phase: 'ready' }
    | { readonly phase: 'unavailable'; readonly reason: 'sign-in-required' }
    | { readonly phase: 'failed'; readonly message: string }
  export interface SynthesisProvider {
    readonly info: SynthesisProviderInfo
    readonly availability?: { snapshot(): SynthesisAvailability; subscribe(listener: () => void): () => void }
    synthesize(input: { readonly text: string; readonly voice: string }, signal: AbortSignal): AsyncIterable<Uint8Array>
  }
  export type {}
}
declare module '@deepseek-ai/dsh-typert-protocol' {
  export class TypertRemoteService {
    constructor(ctx: unknown, namespace: string, options?: { readonly namespace?: string })
  }
  /**
   * Mark a method as a wire endpoint.
   *
   * Typed as a plain decorator so it works both bare and called with options; the generator is what
   * reads the options at build time, and the runtime never inspects the shape this declaration shows.
   */
  export function Remote(...args: readonly unknown[]): any
  export const RemoteError: unknown
}