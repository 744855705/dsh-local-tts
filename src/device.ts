/**
 * What the machine can run, decided once at activation.
 *
 * The plugin never assumes a card: it asks the driver what is there and how much of it a model may
 * hold, then hands the answer to {@link shownProviders}. A machine with no card keeps the CPU
 * entries, which is the only set that is guaranteed to work everywhere.
 */
import { execFile } from 'node:child_process'
import { totalmem } from 'node:os'
import { promisify } from 'node:util'
import { PROVIDERS, type ProviderSpec } from './catalog.ts'
import type { HostPlatform } from './types.ts'

const run = promisify(execFile)

/** Backend the shared audio.cpp runtime is compiled against. */
export type Backend = 'hip' | 'vulkan' | 'cuda' | 'metal' | 'cpu'

/** What the machine offers. `vramBytes` of zero means no usable card. */
export interface DeviceProfile {
  readonly platform: HostPlatform
  readonly backend: Backend
  readonly vramBytes: number
  /** Driver-reported card name, for the log line only. */
  readonly name: string
}

/** Portion of the reported device memory a model may use; the rest is the driver's own. */
export const USABLE_RATIO = 0.9

/**
 * Memory a model may hold on a card of this size.
 * @param vramBytes - total device memory.
 * @returns the usable figure.
 */
export function usableBytes(vramBytes: number): number {
  return vramBytes <= 0 ? 0 : Math.floor(vramBytes * USABLE_RATIO)
}

/**
 * Whether this harness process is running inside an Android guest.
 *
 * A PRoot Ubuntu reports `linux`, so the answer comes from the system image the host binds into
 * the guest: both markers are required, because either alone appears on a misconfigured desktop.
 * @param exists - file existence check, injected for tests.
 * @returns true when the host is an Android system image.
 */
export function isAndroidHost(exists: (path: string) => boolean): boolean {
  return exists('/system/lib64/libc.so') && exists('/vendor/lib64/hw')
}

/**
 * Keep the entries this device can run, in catalogue order.
 *
 * Three rules, applied in order: a backend-less machine keeps only the CPU entries; an Android
 * host keeps only FP16 weights, because its Vulkan driver has no integer dot product; and an entry
 * whose weights would not fit in the card is dropped rather than shown as broken.
 * @param profile - what the machine offers.
 * @param specs - catalogue to filter.
 * @returns the entries to register.
 */
export function shownProviders(profile: DeviceProfile, specs: readonly ProviderSpec[] = PROVIDERS): readonly ProviderSpec[] {
  const usable = usableBytes(profile.vramBytes)
  return specs.filter((spec) => {
    if (spec.device === 'cpu') return true
    if (profile.backend === 'cpu') return false
    if (!spec.platforms.includes(profile.platform)) return false
    if (profile.platform === 'android' && spec.precision !== 'f16') return false
    return spec.requiredBytes <= usable
  })
}

/** Read the greatest total device memory the platform's tools report. */
async function probeVram(backend: Backend): Promise<{ bytes: number; name: string }> {
  try {
    if (backend === 'hip') {
      const { stdout } = await run('rocm-smi', ['--showmeminfo', 'vram', '--json'], { timeout: 10_000 })
      const parsed: unknown = JSON.parse(stdout)
      let best = 0
      for (const card of Object.values(parsed as Record<string, unknown>)) {
        const bytes = Number((card as Record<string, unknown>)['VRAM Total Memory (B)'])
        if (Number.isFinite(bytes) && bytes > best) best = bytes
      }
      return { bytes: best, name: 'AMD GPU' }
    }
    if (backend === 'vulkan') {
      const { stdout } = await run('vulkaninfo', ['--summary'], { timeout: 15_000 })
      const match = /\bdeviceName\s*=\s*(.+)/u.exec(stdout)
      // The summary never states memory, so the caller's override is what decides the filter.
      return { bytes: 0, name: match?.[1]?.trim() ?? 'Vulkan device' }
    }
  } catch (error) {
    // A missing or failing probe means "no usable card", which the CPU entries already cover.
    void error
  }
  return { bytes: 0, name: 'unknown' }
}

/**
 * Decide the backend from the tools that are actually installed.
 *
 * The order matches what the machine can build fastest to slowest; a host with no vendor
 * toolchain falls back to Vulkan, which needs only a driver, and then to the CPU.
 * @param hasTool - command existence check, injected for tests.
 * @returns the backend this machine will use.
 */
export async function detectBackend(hasTool: (command: string) => Promise<boolean>): Promise<Backend> {
  if (await hasTool('hipcc')) return 'hip'
  if (await hasTool('vulkaninfo')) return 'vulkan'
  if (await hasTool('nvcc')) return 'cuda'
  return 'cpu'
}

/**
 * Describe the host. Never throws: an unreadable driver degrades to the CPU profile.
 * @param options - injected probes, for tests.
 * @returns the profile the filter and the runtime builder read.
 */
export async function detectDevice(options: {
  readonly hasTool?: (command: string) => Promise<boolean>
  readonly android?: boolean
  readonly vramOverrideBytes?: number | undefined
} = {}): Promise<DeviceProfile> {
  const platform: HostPlatform = options.android === true ? 'android' : 'desktop'
  const backend = await detectBackend(async (command) => {
    if (options.hasTool === undefined) {
      try {
        await run('sh', ['-c', `command -v ${command}`], { timeout: 5_000 })
        return true
      } catch {
        return false
      }
    }
    return await options.hasTool(command)
  })
  if (backend === 'cpu') return { platform, backend, vramBytes: 0, name: 'CPU only' }
  const probed = await probeVram(backend)
  const override = options.vramOverrideBytes
  // A machine whose driver will not state memory is pinned by the user; without that pin the
  // interface would offer nothing, which is worse than offering too little.
  const vramBytes = override ?? (probed.bytes > 0 ? probed.bytes : Math.floor(totalmem() * 0.5))
  return { platform, backend, vramBytes, name: probed.name }
}
