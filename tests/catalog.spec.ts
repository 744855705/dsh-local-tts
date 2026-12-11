import { describe, expect, it } from 'vitest'
import { PROVIDERS, RETIRED_PROVIDERS, isProviderId, providersOfLine, registeredProviders, requiredBytesFor } from '../src/catalog.ts'

describe('the catalogue', () => {
  it('registers the offered voices, every precision of a model line and Kokoro retired', () => {
    expect(PROVIDERS).toHaveLength(5)
    expect(providersOfLine('qwen3-tts-1.7b')).toHaveLength(2)
    expect(providersOfLine('qwen3-tts-0.6b')).toHaveLength(2)
    // One published archive carries this line, so only the Q8_0 precision is offered.
    expect(providersOfLine('cosyvoice3')).toHaveLength(1)
    // Retired, not deleted: the line keeps its entry but nothing offers it.
    expect(providersOfLine('kokoro-82m')).toHaveLength(0)
    expect(RETIRED_PROVIDERS.map(spec => spec.id)).toEqual(['local-kokoro-82m-cpu'])
  })

  it('gives every voice a distinct id and at least one weight file', () => {
    const ids = new Set(PROVIDERS.map(spec => spec.id))
    expect(ids.size).toBe(PROVIDERS.length)
    for (const spec of PROVIDERS) {
      expect(spec.files.length).toBeGreaterThan(0)
      expect(spec.voices.length).toBeGreaterThan(0)
      expect(isProviderId(spec.id)).toBe(true)
    }
  })

  it('leaves the CPU voice with no device budget to check', () => {
    // The retired entries count too: restoring Kokoro must not reintroduce a device budget for it.
    expect([...PROVIDERS, ...RETIRED_PROVIDERS].filter(spec => spec.device === 'cpu').every(spec => spec.requiredBytes === 0)).toBe(true)
  })

  it('rounds the loading peak up to a whole 100 MB', () => {
    const gib = 1024 ** 3
    expect(requiredBytesFor(gib) / gib).toBeCloseTo(1.4, 5)
  })

  it('honours the configured list as a second filter', () => {
    const shown = PROVIDERS.filter(spec => spec.device === 'gpu')
    expect(registeredProviders(['local-qwen3-tts-0.6b-q8'], shown).map(spec => spec.id)).toEqual(['local-qwen3-tts-0.6b-q8'])
    expect(registeredProviders([], shown)).toHaveLength(shown.length)
  })
})
