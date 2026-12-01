import { describe, expect, it } from 'vitest'
import { PROVIDERS, isProviderId, providersOfLine, requiredBytesFor } from '../src/catalog.ts'
import { registeredProviders } from '../src/index.ts'

describe('the catalogue', () => {
  it('registers eight voices, twice per model line except Kokoro', () => {
    expect(PROVIDERS).toHaveLength(8)
    expect(providersOfLine('qwen3-tts-1.7b')).toHaveLength(2)
    expect(providersOfLine('qwen3-tts-0.6b')).toHaveLength(2)
    expect(providersOfLine('cosyvoice3')).toHaveLength(2)
    expect(providersOfLine('kokoro-82m')).toHaveLength(2)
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
    expect(PROVIDERS.filter(spec => spec.device === 'cpu').every(spec => spec.requiredBytes === 0)).toBe(true)
  })

  it('rounds the loading peak up to a whole 100 MB', () => {
    const gib = 1024 ** 3
    expect(requiredBytesFor(gib)).toBeCloseTo(1.4, 5)
  })

  it('honours the configured list as a second filter', () => {
    const shown = PROVIDERS.filter(spec => spec.device === 'gpu')
    expect(registeredProviders(['local-kokoro-82m-cpu'], shown).map(spec => spec.id)).toEqual(['local-kokoro-82m-cpu'])
    expect(registeredProviders([], shown)).toHaveLength(shown.length)
  })
})
