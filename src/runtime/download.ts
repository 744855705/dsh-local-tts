/**
 * Streaming HTTPS download with range segments, verification and progress.
 *
 * Segmented transfer matters because the archives are gigabytes and a single connection does not
 * saturate a fast link; verification matters because a truncated archive only fails minutes later,
 * inside the compiler.
 */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { open, rm, stat } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { get as httpsGet } from 'node:https'
import { pipeline } from 'node:stream/promises'
import type { AssetPart, AssetRecord } from './assets.ts'

/** What a caller learns while bytes arrive. */
export interface DownloadProgress {
  readonly completedBytes: number
  /** Present only when the size is known. */
  readonly totalBytes?: number
}

/** Options for one download. */
export interface DownloadOptions {
  readonly signal: AbortSignal
  /** Parallel range requests; 1 streams the file through one connection. */
  readonly segments?: number | undefined
  /** Reports bytes so a settings page can show progress; already throttled by the caller. */
  readonly onProgress?: ((progress: DownloadProgress) => void) | undefined
 /** Whole-request deadline; a stalled transfer is cut rather than left hanging. */
  readonly timeoutMs?: number | undefined
}

/** Redirect hops followed before giving up. */
const MAX_REDIRECTS = 5

/** Smallest archive worth splitting. */
export const MIN_SEGMENTED_BYTES = 64 * 1024 * 1024

/** Never open more connections than this. */
const MAX_SEGMENTS = 16

/**
 * Verify a file against its published record.
 * @param path - file to read.
 * @param record - expected length and digest.
 * @returns true when both match.
 */
export async function verifyFile(path: string, record: AssetRecord): Promise<boolean> {
  const handle = await open(path, 'r').catch(() => undefined)
  if (handle === undefined) return false
  try {
    const stats = await handle.stat()
    if (stats.size !== record.bytes) return false
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    let position = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
      if (bytesRead === 0) break
      hash.update(buffer.subarray(0, bytesRead))
      position += bytesRead
    }
    return hash.digest('hex') === record.sha256
  } finally {
    await handle.close()
  }
}

/**
 * Open one response, following redirects; non-HTTPS URLs are refused.
 * @param timeoutMs - cut the connection when it stalls this long; activity resets the clock, so a
 * slow but moving transfer is never killed the way a whole-request deadline would kill it.
 */
async function openStream(url: string, signal: AbortSignal, hops: number,
  headers: Record<string, string>, expected: readonly number[], timeoutMs?: number | undefined): Promise<IncomingMessage> {
  signal.throwIfAborted()
  if (!url.startsWith('https://')) throw new Error(`dsh-local-tts refuses a non-HTTPS download: ${url}`)
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const request = httpsGet(url, { signal, headers, ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }) }, resolve)
    request.once('error', reject)
    if (timeoutMs !== undefined) {
      request.once('timeout', () => {
        request.destroy(new Error(`dsh-local-tts download stalled for ${timeoutMs}ms: ${url}`))
      })
    }
  })
  const status = response.statusCode ?? 0
  if (status >= 300 && status < 400) {
    const location = response.headers.location
    response.resume()
    if (location === undefined) throw new Error(`dsh-local-tts download from ${url} redirected without a location`)
    if (hops >= MAX_REDIRECTS) throw new Error(`dsh-local-tts download from ${url} exceeded ${MAX_REDIRECTS} redirects`)
    return await openStream(new URL(location, url).href, signal, hops + 1, headers, expected, timeoutMs)
  }
  if (!expected.includes(status)) {
    response.resume()
    throw new Error(`dsh-local-tts download failed with HTTP ${status} from ${url}`)
  }
  return response
}

/** Stream the whole archive through one connection. */
async function downloadSingle(url: string, destination: string, record: AssetRecord, options: DownloadOptions): Promise<void> {
  const response = await openStream(url, options.signal, 0, {}, [200], options.timeoutMs)
  let received = 0
  const meter = new (await import('node:stream')).Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.byteLength
      options.onProgress?.({ completedBytes: received, totalBytes: record.bytes })
      callback(null, chunk)
    },
  })
  try {
    await pipeline(response, meter, createWriteStream(destination), { signal: options.signal })
  } catch (error) {
    await rm(destination, { force: true })
    throw error
  }
  if (!(await verifyFile(destination, record))) {
    await rm(destination, { force: true })
    throw new Error(`dsh-local-tts download of ${record.sha256.slice(0, 12)}… failed verification`)
  }
}

/** One range request written into place. */
async function downloadSegment(url: string, target: string, start: number, end: number,
  options: DownloadOptions, report: (bytes: number) => void): Promise<void> {
  const response = await openStream(url, options.signal, 0, { Range: `bytes=${start}-${end}` }, [206, 200], options.timeoutMs)
  let received = 0
  const meter = new (await import('node:stream')).Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.byteLength
      report(chunk.byteLength)
      callback(null, chunk)
    },
  })
  await pipeline(response, meter, createWriteStream(target, { flags: 'w' }), { signal: options.signal })
  const expected = end - start + 1
  if (received !== expected) throw new Error(`dsh-local-tts segment ${start}-${end} got ${received} bytes, not ${expected}`)
}

/** Split the archive into ranges, pull them in parallel, then join and verify. */
async function downloadSegmented(url: string, destination: string, record: AssetRecord,
  options: DownloadOptions, segments: number): Promise<void> {
  const size = record.bytes
  const parts = segments
  const chunk = Math.ceil(size / parts)
  const piecePaths: string[] = []
  const sent = new Array<number>(parts).fill(0)
  const report = (index: number, bytes: number): void => {
    sent[index] = (sent[index] ?? 0) + bytes
    const done = sent.reduce((sum, value) => sum + value, 0)
    options.onProgress?.({ completedBytes: done, totalBytes: size })
  }
  try {
    await Promise.all(Array.from({ length: parts }, async (_unused, index) => {
      const start = index * chunk
      const end = Math.min(size - 1, start + chunk - 1)
      if (start > end) return
      const piece = `${destination}.part${index}`
      piecePaths.push(piece)
      await downloadSegment(url, piece, start, end, options, (bytes) => { report(index, bytes) })
    }))
    const out = createWriteStream(destination)
    for (const piece of piecePaths) {
      // Streamed, not read whole: a segment of a multi-gigabyte archive is hundreds of megabytes,
      // and the join has no reason to hold one in memory. `pipeline` owns the drain bookkeeping; a
      // hand-rolled write loop piles one error listener per backpressure stall onto `out`.
      await pipeline(createReadStream(piece), out, { end: false })
    }
    await new Promise<void>((resolve, reject) => { out.end((error?: Error | null) => { if (error) reject(error); else resolve() }) })
  } finally {
    await Promise.all(piecePaths.map(async piece => await rm(piece, { force: true })))
  }
  if (!(await verifyFile(destination, record))) {
    await rm(destination, { force: true })
    throw new Error(`dsh-local-tts download of ${record.sha256.slice(0, 12)}… failed verification`)
  }
}

/**
 * Download one archive to `destination` and prove it matches the record.
 *
 * A segmented transfer that fails for any reason other than cancellation is retried as a single
 * stream, because a server ignoring ranges or one flaky connection must not cost the user the whole
 * install.
 * @param url - absolute HTTPS URL.
 * @param destination - file to create.
 * @param record - expected length and digest.
 * @param options - cancellation, segments and progress.
 */
export async function downloadArchive(url: string, destination: string, record: AssetRecord,
  options: DownloadOptions): Promise<void> {
  const segments = Math.min(options.segments ?? 1, MAX_SEGMENTS)
  if (segments > 1 && record.bytes >= MIN_SEGMENTED_BYTES) {
    try {
      await downloadSegmented(url, destination, record, options, segments)
      return
    } catch (error) {
      if (options.signal.aborted) throw error
      await rm(destination, { force: true })
    }
  }
  await downloadSingle(url, destination, record, options)
}

/**
 * Download an archive, whether it is one file or several.
 *
 * A release that splits an archive hands over the joined bytes as one file, so the parts are pulled
 * in order and appended: the caller then verifies the result against the joined digest, which is what
 * proves the parts are complete and belong together.
 * @param urlOf - absolute URL of one asset name under the release.
 * @param destination - file to create; removed when verification fails.
 * @param record - expected length and digest of the joined archive.
 * @param options - cancellation, segments and progress.
 */
export async function downloadAsset(urlOf: (name: string) => string, destination: string,
  record: AssetRecord, options: DownloadOptions): Promise<void> {
  const parts: readonly AssetPart[] = record.parts ?? [{ name: '', sha256: record.sha256, bytes: record.bytes }]
  if (record.parts === undefined) {
    await downloadArchive(urlOf(''), destination, record, options)
    return
  }
  const total = parts.reduce((sum, part) => sum + part.bytes, 0)
  const pieces: string[] = []
  let passed = 0
  try {
    for (const [index, part] of parts.entries()) {
      options.signal.throwIfAborted()
      const piece = `${destination}.piece${index}`
      pieces.push(piece)
      const base = passed
      await downloadArchive(urlOf(part.name), piece, part, {
        ...options,
        onProgress: (progress) => { options.onProgress?.({ completedBytes: base + progress.completedBytes, totalBytes: total }) },
      })
      passed += part.bytes
    }
    const out = createWriteStream(destination)
    for (const piece of pieces) {
      await pipeline(createReadStream(piece), out, { end: false })
    }
    // `end: false` leaves `out` open by design, so the join must close it explicitly:
    // `finished(out)` alone waits for a finish event that never comes and hangs the install.
    await new Promise<void>((resolve, reject) => { out.end((error?: Error | null) => { if (error) reject(error); else resolve() }) })
  } finally {
    await Promise.all(pieces.map(async piece => await rm(piece, { force: true })))
  }
  if (!(await verifyFile(destination, record))) {
    await rm(destination, { force: true })
    throw new Error(`dsh-local-tts joined archive of ${parts.length} part(s) failed verification`)
  }
}

/**
 * Bytes already on disk for one archive, for progress reporting between runs.
 * @param path - candidate file.
 * @returns its size, or zero.
 */
export async function existingBytes(path: string): Promise<number> {
  return await stat(path).then(stats => stats.size, () => 0)
}