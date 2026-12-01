/**
 * Compiling the one runtime every provider shares.
 *
 * The binary is compiled on the machine that runs it, for the machine's own GPU target; a copied
 * binary binds the wrong driver. Two rules keep that from multiplying: the compile runs under a
 * lock, so a second caller waits rather than starting a second build, and it only starts once the
 * caller's downloads are finished, because the download is the long pole and the compiler is not.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Backend } from '../device.ts'
import { RUNTIME_SOURCE_ARCHIVE, assetFor, assetUrl, type AssetManifest } from './assets.ts'
import { downloadAsset, type DownloadProgress } from './download.ts'
import { acquireLock, runtimeLockPath } from './lock.ts'
import { inflateRawSync } from 'node:zlib'

const run = promisify(execFile)

/**
 * CMake flags that select one backend.
 *
 * audio.cpp names its switches `ENGINE_ENABLE_*`; the ggml ones come from the ggml tree it vendors
 * and are passed alongside because the backend is chosen there, not in the wrapper.
 */
const BACKEND_FLAGS: Readonly<Record<Backend, readonly string[]>> = {
  hip: ['-DENGINE_ENABLE_HIP=ON', '-DGGML_HIP=ON', '-DCMAKE_BUILD_RPATH_USE_ORIGIN=ON'],
  vulkan: ['-DENGINE_ENABLE_VULKAN=ON', '-DGGML_VULKAN=ON', '-DCMAKE_BUILD_RPATH_USE_ORIGIN=ON'],
  cuda: ['-DENGINE_ENABLE_CUDA=ON', '-DGGML_CUDA=ON', '-DCMAKE_BUILD_RPATH_USE_ORIGIN=ON'],
  metal: ['-DENGINE_ENABLE_METAL=ON', '-DGGML_METAL=ON', '-DCMAKE_BUILD_RPATH_USE_ORIGIN=ON'],
  cpu: ['-DCMAKE_BUILD_RPATH_USE_ORIGIN=ON'],
}

/** Directory layouts a finished build may put its executables in. */
const OUTPUT_DIRECTORIES: readonly (readonly string[])[] = [
  ['bin'], ['bin', 'Release'], ['bin', 'RelWithDebInfo'], ['Release', 'bin'], ['RelWithDebInfo', 'bin'],
]

/** Name of the server executable the build produces. */
const SERVER_STEM = 'audiocpp_server'

/** Source tree for the pinned runtime. */
export function sourceDirectory(dataRoot: string): string {
  return join(dataRoot, 'runtime', 'src')
}

/** Build directory for one backend. */
export function buildDirectory(dataRoot: string, backend: Backend): string {
  return join(dataRoot, 'runtime', `build-${backend}`)
}

/**
 * Every path the server binary may have been written to.
 * @param dataRoot - cache root.
 * @param backend - backend the binary was compiled for.
 * @returns candidates, most likely first.
 */
export function runtimeCandidates(dataRoot: string, backend: Backend): string[] {
  const root = buildDirectory(dataRoot, backend)
  return OUTPUT_DIRECTORIES.map(segments => join(root, ...segments, SERVER_STEM))
}

/**
 * The first candidate that exists.
 * @param dataRoot - cache root.
 * @param backend - backend the binary was compiled for.
 * @returns the path, or undefined when the build has not produced one.
 */
export function findRuntimeSync(dataRoot: string, backend: Backend): string | undefined {
  return runtimeCandidates(dataRoot, backend).find(candidate => existsSync(candidate))
}

/**
 * Whether a file is a runnable image on this platform.
 *
 * Judged by the header rather than the size: a truncated download and a thin launcher differ in
 * format, and only one of them is a build.
 * @param path - candidate.
 * @returns true for an executable ELF or Mach-O file.
 */
export async function isRunnableImage(path: string): Promise<boolean> {
  const { open } = await import('node:fs/promises')
  const handle = await open(path, 'r').catch(() => undefined)
  if (handle === undefined) return false
  try {
    const header = Buffer.alloc(4)
    await handle.read(header, 0, 4, 0)
    await (await import('node:fs/promises')).access(path, 1)
    return header.readUInt32BE(0) === 0x7f454c46 || header.readUInt32BE(0) === 0xfeedfacf
  } catch {
    return false
  } finally {
    await handle.close()
  }
}

/** Inputs for one build. */
export interface BuildInput {
  readonly dataRoot: string
  readonly baseUrl: string
  readonly manifest: AssetManifest
  readonly backend: Backend
  readonly jobs: number
  readonly downloadSegments: number
  readonly waitMs: number
  readonly signal: AbortSignal
  /** Reports a human-readable step so the settings page can show what is happening. */
  readonly onStep?: ((step: string) => void) | undefined
  /** Reports bytes while the pinned source archive arrives, so the page can draw its own bar. */
  readonly onBytes?: ((progress: DownloadProgress) => void) | undefined
}

/**
 * Ensure the shared runtime exists, compiling it when it does not.
 *
 * The lock covers the source download as well as the compile: two providers preparing together
 * must neither start two compilers over one build directory nor race on unpacking `runtime/src`
 * (one would `rm` the tree the other is renaming into place). Nothing useful happens in the
 * source download that a waiter could do in parallel, so waiting earlier costs nothing and the
 * second caller reuses both the tree and the binary.
 * @param input - roots, backend, toolchain sizing and cancellation.
 * @returns the absolute path to `audiocpp_server`.
 */
export async function ensureRuntime(input: BuildInput): Promise<string> {
  const existing = findRuntimeSync(input.dataRoot, input.backend)
  if (existing !== undefined && await isRunnableImage(existing)) return existing
  const release = await acquireLock(runtimeLockPath(input.dataRoot), `build ${input.backend}`, input.signal, input.waitMs)
  try {
    const fresh = findRuntimeSync(input.dataRoot, input.backend)
    if (fresh !== undefined && await isRunnableImage(fresh)) return fresh
    await fetchSource(input)
    input.onStep?.('compile')
    await compile(input)
    const built = findRuntimeSync(input.dataRoot, input.backend)
    if (built === undefined || !(await isRunnableImage(built))) {
      throw new Error('dsh-local-tts compiled the runtime but the expected server binary is not there')
    }
    input.onStep?.('done')
    return built
  } finally {
    await release()
  }
}

/**
 * Download and expand the pinned source when the tree is not there yet.
 *
 * The archive holds one top-level directory named after the release, so the tree is moved up one
 * level and the build never depends on that name.
 */
async function fetchSource(input: BuildInput): Promise<void> {
  const source = sourceDirectory(input.dataRoot)
  if (existsSync(join(source, 'CMakeLists.txt'))) return
  input.onStep?.('download')
  const record = assetFor(input.manifest, RUNTIME_SOURCE_ARCHIVE)
  const cache = join(input.dataRoot, '.cache')
  await mkdir(cache, { recursive: true })
  const archive = join(cache, RUNTIME_SOURCE_ARCHIVE)
  await downloadAsset((name) => assetUrl(input.baseUrl, input.manifest, name === '' ? RUNTIME_SOURCE_ARCHIVE : name), archive, record, {
    signal: input.signal, segments: input.downloadSegments, onProgress: input.onBytes,
  })
  const staging = join(input.dataRoot, 'runtime', 'src-staging')
  await rm(staging, { recursive: true, force: true })
  try {
    await expandZip(await readFile(archive), staging)
    const names = await readdir(staging)
    const nested = names.length === 1 ? join(staging, names[0] as string) : staging
    const root = existsSync(join(nested, 'CMakeLists.txt')) ? nested : staging
    await rm(source, { recursive: true, force: true })
    await rename(root, source)
  } finally {
    await rm(staging, { recursive: true, force: true })
    await rm(archive, { force: true })
  }
}

/**
 * Expand a zip into `destination`.
 *
 * Kept here rather than in `./zip.ts` because the runtime archive is the only one the build opens
 * and the expansion is the part that must never write outside the tree.
 * @param bytes - archive contents.
 * @param destination - directory to write into.
 */
async function expandZip(bytes: Buffer, destination: string): Promise<void> {
  const { resolve, sep } = await import('node:path')
  const root = resolve(destination)
  const end = (() => {
    const floor = Math.max(0, bytes.length - 65_557)
    for (let index = bytes.length - 22; index >= floor; index -= 1) {
      if (bytes.readUInt32LE(index) === 0x06054b50) return index
    }
    throw new Error('dsh-local-tts runtime archive is not a zip file')
  })()
  const count = bytes.readUInt16LE(end + 10)
  let cursor = bytes.readUInt32LE(end + 16)
  for (let index = 0; index < count; index += 1) {
    if (bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error('dsh-local-tts zip central directory is damaged')
    const method = bytes.readUInt16LE(cursor + 10)
    const compressedSize = bytes.readUInt32LE(cursor + 20)
    const uncompressedSize = bytes.readUInt32LE(cursor + 24)
    const nameLength = bytes.readUInt16LE(cursor + 28)
    const extraLength = bytes.readUInt16LE(cursor + 30)
    const commentLength = bytes.readUInt16LE(cursor + 32)
    const offset = bytes.readUInt32LE(cursor + 42)
    const name = bytes.toString('utf8', cursor + 46, cursor + 46 + nameLength)
    cursor += 46 + nameLength + extraLength + commentLength
    const target = resolve(join(root, name))
    if (target !== root && !target.startsWith(root + sep)) {
      throw new Error(`dsh-local-tts zip entry escapes the destination: ${name}`)
    }
    if (name.endsWith('/')) {
      await mkdir(target, { recursive: true })
      continue
    }
    if (bytes.readUInt32LE(offset) !== 0x04034b50) throw new Error(`dsh-local-tts zip entry ${name} has no local header`)
    const start = offset + 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28)
    const raw = bytes.subarray(start, start + compressedSize)
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : undefined
    if (data === undefined) throw new Error(`dsh-local-tts zip entry ${name} uses unsupported method ${method}`)
    if (data.length !== uncompressedSize) throw new Error(`dsh-local-tts zip entry ${name} is truncated`)
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, data)
  }
}

/**
 * Configure and compile.
 *
 * Kept apart from {@link ensureRuntime} so the lock's critical section says only what it protects.
 */
async function compile(input: BuildInput): Promise<void> {
  const build = buildDirectory(input.dataRoot, input.backend)
  await mkdir(build, { recursive: true })
  const configure = ['-S', sourceDirectory(input.dataRoot), '-B', build, '-DCMAKE_BUILD_TYPE=Release', ...BACKEND_FLAGS[input.backend]]
  try {
    await run('cmake', configure, { timeout: 20 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 })
    await run('cmake', ['--build', build, '--parallel', String(input.jobs)], { timeout: 4 * 60 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 })
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    const tail = text.split('\n').slice(-20).join('\n')
    throw new Error(`dsh-local-tts could not compile the ${input.backend} runtime: ${tail}`)
  }
}