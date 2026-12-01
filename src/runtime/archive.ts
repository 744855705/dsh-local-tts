/**
 * Weights ship as a `tar.zst`, which Node cannot expand on its own.
 *
 * `tar` with zstd support is present on every current distribution, so the extraction is handed to
 * it rather than reimplemented; a missing tool is reported as what to install instead of surfacing
 * as a corrupted model later.
 */
import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)

/**
 * Expand a `tar.zst` archive.
 * @param archive - absolute path to the archive.
 * @param destination - directory to expand into; created when missing.
 * @throws when the archive cannot be read or no zstd-capable `tar` is installed.
 */
export async function extractTarZst(archive: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true })
  try {
    await run('tar', ['--zstd', '-xf', archive, '-C', destination], { timeout: 30 * 60 * 1000 })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`dsh-local-tts could not expand ${archive}: ${reason}. Install zstd and GNU tar, then prepare again`)
  }
}
