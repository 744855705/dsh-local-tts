/**
 * How a preparation state reads through the DSH synthesis contract.
 *
 * Kept apart from the provider so the mapping can be exercised without the host's packages: it is
 * the one place that decides what an unfinished installation looks like to the read-aloud UI.
 */
import type { SynthesisAvailability } from '@deepseek-ai/dsh-text-to-speech/types'
import type { PrepareState } from './types.ts'

/**
 * Turn a preparation state into the availability the contract understands.
 *
 * The contract has no "installing" phase, so anything unfinished reads as unavailable and says what
 * it is waiting for; only a complete installation reads as ready. The settings surface, not this
 * value, is where byte progress belongs.
 * @param state - latest preparation state.
 * @returns the availability the registry publishes.
 */
export function availabilityOf(state: PrepareState): SynthesisAvailability {
  switch (state.phase) {
    case 'ready': return { phase: 'ready' }
    case 'failed': return { phase: 'failed', message: state.message }
    case 'downloading': return { phase: 'failed', message: `dsh-local-tts is downloading ${state.resource}` }
    case 'unprepared': return { phase: 'failed', message: 'dsh-local-tts has not installed this voice yet' }
    case 'checking': return { phase: 'failed', message: 'dsh-local-tts is checking this voice' }
    case 'extracting': return { phase: 'failed', message: 'dsh-local-tts is expanding this voice' }
    case 'verifying': return { phase: 'failed', message: 'dsh-local-tts is verifying this voice' }
    case 'loading': return { phase: 'failed', message: 'dsh-local-tts is building the speech runtime' }
    case 'cancelled': return { phase: 'failed', message: 'dsh-local-tts cancelled this installation' }
    /* v8 ignore next -- the union is closed, so this is the exhaustiveness guard. */
    default: return { phase: 'failed', message: 'dsh-local-tts is not ready' }
  }
}
