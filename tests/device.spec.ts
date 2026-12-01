import { describe, expect, it } from 'vitest'
import { PROVIDERS } from '../src/catalog.ts'
import { shownProviders, usableBytes, type DeviceProfile } from '../src/device.ts'

const desktop: DeviceProfile = { platform: 'desktop', backend: 'hip', vramBytes: 24 * 1024 ** 3, name: 'RX 7900 XTX' }
const phone: DeviceProfile = { platform: 'android', backend: 'vulkan', vramBytes: 12 * 1024 ** 3, name: 'Adreno' }
const noCard: DeviceProfile = { platform: 'desktop', backend: 'cpu', vramBytes: 0, name: 'CPU only' }

describe('the device filter', () => {
  it('offers every GPU voice plus the CPU one on a 24 GB card', () => {
    expect(shownProviders(desktop).map(spec => spec.id)).toEqual(PROVIDERS.map(spec => spec.id))
  })

  it('drops quantised weights on Android, whose Vulkan driver has no integer dot product', () => {
    const shown = shownProviders(phone).map(spec => spec.id)
    expect(shown).toContain('local-qwen3-tts-0.6b-f16')
    expect(shown).not.toContain('local-qwen3-tts-0.6b-q8')
    expect(shown.every(id => !id.endsWith('-q8'))).toBe(true)
  })

  it('drops a model the card cannot hold rather than showing it as broken', () => {
    const small: DeviceProfile = { ...desktop, vramBytes: 4 * 1024 ** 3 }
    const shown = shownProviders(small).map(spec => spec.id)
    expect(shown).toContain('local-qwen3-tts-0.6b-f16')
    expect(shown).not.toContain('local-qwen3-tts-1.7b-f16')
  })

  it('offers nothing when no card answers and no CPU voice is published', () => {
    expect(shownProviders(noCard).map(spec => spec.id)).toEqual([])
  })

  it('reserves a tenth of the device for the driver', () => {
    expect(usableBytes(1000)).toBe(900)
    expect(usableBytes(0)).toBe(0)
  })
})
