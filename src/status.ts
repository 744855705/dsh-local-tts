/**
 * What the settings page reads: every voice this plugin could offer, whether this machine can run it,
 * and how far its preparation has got.
 *
 * Rows exist for refused voices too, so a user who expected a voice sees why it is missing instead of
 * a shorter list with no explanation.
 */
import type { ProviderSpec } from './catalog.ts'
import { usableBytes, type DeviceProfile } from './device.ts'
import type { PrepareState, ReferenceVoice, VoiceCatalogView, VoiceRowView } from './types.ts'

/**
 * Why a voice is not offered on this device, or undefined when it is.
 * @param spec - catalogue entry.
 * @param device - what the machine offers.
 * @returns the reason shown next to the row.
 */
export function rejectionReason(spec: ProviderSpec, device: DeviceProfile): string | undefined {
  if (spec.device === 'cpu') return undefined
  if (device.backend === 'cpu') return 'no usable graphics card'
  if (!spec.platforms.includes(device.platform)) return `not offered on ${device.platform}`
  if (device.platform === 'android' && spec.precision !== 'f16') return 'this driver has no integer dot product'
  if (spec.requiredBytes > usableBytes(device.vramBytes)) return 'the card has not enough memory'
  return undefined
}

/** Inputs for one catalogue observation. */
export interface CatalogInput {
  readonly specs: readonly ProviderSpec[]
  readonly device: DeviceProfile
  readonly states: ReadonlyMap<string, PrepareState>
  readonly registered: ReadonlySet<string>
  readonly references: readonly ReferenceVoice[]
  /** Provider the read-aloud UI reads with. */
  readonly selected: string
}

/**
 * Build one consistent observation for the settings page.
 * @param input - catalogue, device, preparation states and stored recordings.
 * @returns every voice, refused ones included.
 */
export function voiceCatalog(input: CatalogInput): VoiceCatalogView {
  const usable = usableBytes(input.device.vramBytes)
  return {
    device: { backend: input.device.backend, usableBytes: usable, name: input.device.name },
    references: input.references,
    voices: input.specs.map((spec): VoiceRowView => {
      const reason = rejectionReason(spec, input.device)
      const runnable = reason === undefined && input.registered.has(spec.id)
      const state = input.states.get(spec.id) ?? { phase: 'unprepared' }
      return {
        id: spec.id,
        label: spec.label,
        model: spec.line,
        precision: spec.precision,
        device: spec.device,
        languages: spec.languages,
        voices: spec.voices,
        downloadBytes: spec.downloadBytes,
        requiredBytes: spec.requiredBytes,
        runnable,
        ready: runnable && state.phase === 'ready',
        clone: spec.clone,
        selected: spec.id === input.selected,
        state,
        ...(reason === undefined ? {} : { reason }),
      }
    }),
  }
}

/**
 * How many voices each side of the filter holds.
 * @param view - the page's observation.
 * @returns offered and refused counts, for the section header.
 */
export function voiceCounts(view: VoiceCatalogView): { readonly offered: number; readonly refused: number } {
  const offered = view.voices.filter(row => row.runnable).length
  return { offered, refused: view.voices.length - offered }
}
