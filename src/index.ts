/**
 * Local speech synthesis for DSH.
 *
 * Activation decides what the machine can run, registers one provider per selectable voice, and
 * shares one audio.cpp runtime behind all of them: the weights are downloaded per model line and the
 * binary is compiled once, under a lock, no matter how many voices are prepared at the same time.
 * Nothing is downloaded and nothing is compiled until a voice is prepared.
 * @module dsh-local-tts
 */
import { existsSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-text-to-speech'
import { Config, resolveConfig } from './config.ts'
import { PROVIDERS, isProviderId, providersOfLine, type ProviderSpec } from './catalog.ts'
import { activate, type Activation } from './activation.ts'
import { detectDevice, isAndroidHost, shownProviders } from './device.ts'
import Controller from './controller.ts'

export { Config, resolveConfig } from './config.ts'
export { PROVIDERS, providersOfLine }
export { rejectionReason, voiceCounts } from './status.ts'
export { availabilityOf } from './availability.ts'
export { CLONE_PREFIX, cloneName, isCloneVoice, normaliseRecording, validateName } from './voices.ts'
export type { VoiceCatalogView, VoiceRowView, ReferenceVoice } from './types.ts'
export type { PrepareState, PrepareStep } from './types.ts'
export type { Backend, DeviceProfile } from './device.ts'
export { Controller }

export const name = 'dsh-local-tts'
export const inject = ['textToSpeech']

/** Holds the activation so the service and the disposer see the same one. */
interface Live {
  current: Activation | undefined
}

const live: Live = { current: undefined }

/**
 * Apply the two filters a voice has to pass.
 *
 * The device decides what it can run; the configuration decides what the user wants listed. Both are
 * needed: a card that cannot hold a model must not offer it, and a user who named a subset must not
 * have the rest appear because the card could run them.
 * @param configured - ids from the configuration, or none to accept everything the device can run.
 * @param shown - entries the device can run.
 * @returns the entries to register, in catalogue order.
 */
export function registeredProviders(configured: readonly string[], shown: readonly ProviderSpec[]): readonly ProviderSpec[] {
  const wanted = configured.length === 0 ? undefined : new Set(configured)
  return shown.filter(spec => wanted === undefined || wanted.has(spec.id))
}

/** The activation in force, or undefined before it starts and after it stops. */
export function currentActivation(): Activation | undefined {
  return live.current
}

/**
 * Register the voices this machine can run and keep one runtime behind them.
 * @param ctx - Host registry owner with the speech synthesis service.
 * @param config - validated deployment configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  let disposed = false

  ctx.effect(() => {
    void (async () => {
      const device = await detectDevice({
        android: isAndroidHost(existsSync),
        vramOverrideBytes: resolved.vramOverrideBytes === 0 ? undefined : resolved.vramOverrideBytes,
      })
      if (disposed) return
      const chosen = registeredProviders(resolved.providers, shownProviders(device, PROVIDERS))
      ctx.logger.info(`local-tts: ${device.backend} backend, ${chosen.length} voice(s) offered, ${PROVIDERS.length - chosen.length} filtered out by this device`)
      if (chosen.length === 0) {
        // Saying why is the difference between "this machine has no card" and "the plugin is broken".
        ctx.logger.warn(`local-tts: no voice fits a ${device.backend} device with ${Math.round(device.vramBytes / 1e9)} GB of usable memory`)
        return
      }
      const activation = await activate({ ctx, resolved, device, specs: chosen })
      if (disposed) {
        await activation.dispose()
        return
      }
      live.current = activation
    })().catch((error: unknown) => {
      ctx.logger.error(`local-tts: activation failed: ${String(error)}`)
    })
    // The effect's cleanup stops the activation; nothing else is registered per activation here.
    return () => { disposed = true }
  }, 'local-tts: activation')

  // Constructed once: the Remote service registers its own endpoints from the generated artifact, and
  // every caller reads the activation through the hook so an early call fails with a sentence.
  void new Controller(ctx, { activation: currentActivation, known: isProviderId })

  ctx.effect(() => async () => {
    const current = live.current
    live.current = undefined
    if (current !== undefined) await current.dispose()
  }, 'local-tts: release')
}