/**
 * Reference recordings: what makes a cloning model speak, and where they live.
 *
 * A recording is stored as PCM WAV plus the words spoken in it, because the Qwen3-TTS Base family
 * needs both: without the transcript it falls back to a weaker conditioning path. The file name is
 * the voice id suffix, so `clone:<name>` in a provider's voice list resolves to `<name>.wav` here.
 */
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ReferenceVoice } from './types.ts'

export type { ReferenceVoice }

/** Sample rate every stored recording is converted to; every supported model accepts it. */
export const REFERENCE_SAMPLE_RATE = 24_000

/** Shortest recording a clone can be built from. */
export const MIN_REFERENCE_SECONDS = 3

/** Longest recording kept; past this the prompt crowds out the text being spoken. */
export const MAX_REFERENCE_SECONDS = 30

/** Prefix that distinguishes a reference voice from a built-in voice id. */
export const CLONE_PREFIX = 'clone:'

/** Whether a voice id names a reference recording. */
export function isCloneVoice(voice: string): boolean {
  return voice.startsWith(CLONE_PREFIX)
}

/**
 * The recording name inside a clone voice id.
 * @param voice - voice id of the form `clone:<name>`.
 * @returns the name, or undefined for a built-in voice.
 */
export function cloneName(voice: string): string | undefined {
  return isCloneVoice(voice) ? voice.slice(CLONE_PREFIX.length) : undefined
}

/**
 * Reject a name that could escape the voices directory or cannot be selected later.
 * @param name - user-supplied name.
 * @returns the trimmed name.
 * @throws when the name is empty, too long, or carries a path separator.
 */
export function validateName(name: string): string {
  const trimmed = name.trim()
  if (trimmed.length === 0) throw new Error('dsh-local-tts needs a name for the recording')
  if (trimmed.length > 64) throw new Error('dsh-local-tts keeps recording names to 64 characters')
  if (/[\\/:*?"<>|]/u.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new Error(`dsh-local-tts cannot use ${JSON.stringify(name)} as a recording name`)
  }
  if (isCloneVoice(trimmed)) throw new Error('dsh-local-tts reserves the clone: prefix for voice ids')
  return trimmed
}

/** Where reference recordings live under the plugin data root. */
export function voicesDirectory(dataRoot: string): string {
  return join(dataRoot, 'voices')
}

/**
 * Paths of one recording.
 * @param dataRoot - plugin data root.
 * @param name - validated recording name.
 * @returns the audio path and the transcript path.
 */
export function referencePaths(dataRoot: string, name: string): { readonly audio: string; readonly text: string } {
  const directory = voicesDirectory(dataRoot)
  return { audio: join(directory, `${name}.wav`), text: join(directory, `${name}.txt`) }
}

/** Read one little-endian value, refusing a truncated buffer. */
function u32(bytes: Uint8Array, at: number): number {
  if (at + 4 > bytes.byteLength) throw new Error('dsh-local-tts received a truncated WAV file')
  return bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)
}

function u16(bytes: Uint8Array, at: number): number {
  if (at + 2 > bytes.byteLength) throw new Error('dsh-local-tts received a truncated WAV file')
  return bytes[at]! | (bytes[at + 1]! << 8)
}

/** Decoded samples and the rate they were recorded at. */
export interface DecodedWav {
  readonly samples: Float32Array
  readonly sampleRate: number
}

/**
 * Decode a 16-bit or 32-bit float PCM WAV file.
 *
 * Only the formats a browser produces: mono or stereo, PCM or IEEE float, any rate. Anything else is
 * refused rather than guessed at, because a wrong decode would be stored as the user's voice.
 * @param bytes - complete file.
 * @returns samples normalised to -1..1 and the source rate.
 */
export function decodeWav(bytes: Uint8Array): DecodedWav {
  if (bytes.byteLength < 44) throw new Error('dsh-local-tts received an empty recording')
  const tag = String.fromCharCode(...bytes.subarray(0, 4), ...bytes.subarray(8, 12))
  if (tag !== 'RIFFWAVE') throw new Error('dsh-local-tts only accepts WAV recordings')
  let cursor = 12
  let format = 0
  let channels = 0
  let sampleRate = 0
  let bits = 0
  while (cursor + 8 <= bytes.byteLength) {
    const id = String.fromCharCode(...bytes.subarray(cursor, cursor + 4))
    const size = u32(bytes, cursor + 4)
    const body = cursor + 8
    if (id === 'fmt ') {
      format = u16(bytes, body)
      channels = u16(bytes, body + 2)
      sampleRate = u32(bytes, body + 4)
      bits = u16(bytes, body + 14)
    } else if (id === 'data') {
      const end = Math.min(bytes.byteLength, body + size)
      return { samples: decodeSamples(bytes.subarray(body, end), format, channels, bits), sampleRate }
    }
    cursor = body + size + (size % 2)
  }
  throw new Error('dsh-local-tts received a WAV file without audio')
}

/** Turn interleaved sample bytes into mono floats. */
function decodeSamples(data: Uint8Array, format: number, channels: number, bits: number): Float32Array {
  if (channels < 1 || channels > 2) throw new Error(`dsh-local-tts cannot read a ${channels}-channel recording`)
  if (format !== 1 && format !== 3) throw new Error(`dsh-local-tts cannot read WAV format ${format}; send PCM`)
  const width = bits / 8
  if (width !== 2 && width !== 4) throw new Error(`dsh-local-tts cannot read ${bits}-bit samples`)
  const frames = Math.floor(data.byteLength / (width * channels))
  const mono = new Float32Array(frames)
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0
    for (let channel = 0; channel < channels; channel += 1) {
      const at = (frame * channels + channel) * width
      sum += format === 3
        ? view.getFloat32(at, true)
        : view.getInt16(at, true) / 0x8000 * (width === 4 ? 65536 : 1)
    }
    mono[frame] = sum / channels
  }
  return mono
}

/**
 * Resample to the voice reference rate with a windowed averaging kernel.
 *
 * A recording is short and the result is a prompt, not a master: a small kernel is enough and keeps
 * the conversion free of dependencies.
 * @param samples - mono samples.
 * @param from - source rate.
 * @param to - target rate.
 * @returns the same signal at `to` hertz.
 */
export function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return samples
  const ratio = from / to
  const length = Math.max(1, Math.round(samples.length / ratio))
  const out = new Float32Array(length)
  const width = Math.max(1, Math.round(ratio / 2))
  for (let index = 0; index < length; index += 1) {
    const centre = index * ratio
    const start = Math.max(0, Math.floor(centre - width))
    const end = Math.min(samples.length, Math.ceil(centre + width))
    let sum = 0
    for (let at = start; at < end; at += 1) sum += samples[at]!
    out[index] = end > start ? sum / (end - start) : 0
  }
  return out
}

/**
 * Encode mono floats as a 16-bit PCM WAV file.
 * @param samples - mono samples in -1..1.
 * @param sampleRate - rate the samples are at.
 * @returns the complete file.
 */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x46464952, false)
  view.setUint32(4, bytes.byteLength - 8, true)
  view.setUint32(8, 0x45564157, false)
  view.setUint32(12, 0x20746d66, false)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  view.setUint32(36, 0x61746164, false)
  view.setUint32(40, samples.length * 2, true)
  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index]!))
    view.setInt16(44 + index * 2, Math.round(clamped * 0x7fff), true)
  }
  return bytes
}

/**
 * Convert an uploaded recording into the stored form.
 * @param bytes - the file the browser read.
 * @returns the WAV to store and its duration in seconds.
 * @throws when the file is not a readable WAV or falls outside the accepted duration.
 */
export function normaliseRecording(bytes: Uint8Array): { readonly wav: Uint8Array; readonly seconds: number } {
  const decoded = decodeWav(bytes)
  const seconds = decoded.samples.length / decoded.sampleRate
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('dsh-local-tts received a recording with no audio')
  if (seconds < MIN_REFERENCE_SECONDS) {
    throw new Error(`dsh-local-tts needs at least ${MIN_REFERENCE_SECONDS} seconds of speech, got ${seconds.toFixed(1)}`)
  }
  if (seconds > MAX_REFERENCE_SECONDS) {
    throw new Error(`dsh-local-tts keeps at most ${MAX_REFERENCE_SECONDS} seconds of speech, got ${seconds.toFixed(1)}`)
  }
  const samples = resample(decoded.samples, decoded.sampleRate, REFERENCE_SAMPLE_RATE)
  return { wav: encodeWav(samples, REFERENCE_SAMPLE_RATE), seconds: samples.length / REFERENCE_SAMPLE_RATE }
}

/**
 * Every stored recording.
 * @param dataRoot - plugin data root.
 * @returns recordings sorted by name; an absent directory is an empty list.
 */
export async function listReferences(dataRoot: string): Promise<ReferenceVoice[]> {
  const directory = voicesDirectory(dataRoot)
  const names = await readdir(directory).catch(() => [] as string[])
  const found: ReferenceVoice[] = []
  for (const file of names) {
    if (!file.endsWith('.wav')) continue
    const name = file.slice(0, -4)
    const paths = referencePaths(dataRoot, name)
    const info = await stat(paths.audio).catch(() => undefined)
    if (info === undefined) continue
    const transcript = await readFile(paths.text, 'utf8').catch(() => '')
    const seconds = (info.size - 44) / 2 / REFERENCE_SAMPLE_RATE
    found.push({
      name,
      seconds: Math.max(0, Math.round(seconds * 100) / 100),
      transcript: transcript.trim(),
      addedAt: new Date(info.mtimeMs).toISOString(),
    })
  }
  return found.sort((left, right) => left.name.localeCompare(right.name))
}

/**
 * Store one recording and its transcript.
 * @param dataRoot - plugin data root.
 * @param name - validated recording name.
 * @param recording - normalised WAV.
 * @param transcript - the words spoken in it.
 */
export async function saveReference(dataRoot: string, name: string, recording: { readonly wav: Uint8Array; readonly seconds: number },
  transcript: string): Promise<ReferenceVoice> {
  const paths = referencePaths(dataRoot, name)
  await mkdir(voicesDirectory(dataRoot), { recursive: true })
  await writeFile(paths.audio, recording.wav)
  await writeFile(paths.text, transcript.trim())
  return { name, seconds: Math.round(recording.seconds * 100) / 100, transcript: transcript.trim(), addedAt: new Date().toISOString() }
}

/**
 * Delete one recording and its transcript.
 * @param dataRoot - plugin data root.
 * @param name - recording name.
 */
export async function removeReference(dataRoot: string, name: string): Promise<void> {
  const paths = referencePaths(dataRoot, name)
  await Promise.all([rm(paths.audio, { force: true }), rm(paths.text, { force: true })])
}

/**
 * Read one recording for a synthesis request.
 * @param dataRoot - plugin data root.
 * @param name - recording name.
 * @returns the WAV path and the words spoken in it.
 * @throws when the recording is not installed.
 */
export async function loadReference(dataRoot: string, name: string): Promise<{ readonly audio: string; readonly transcript: string }> {
  const paths = referencePaths(dataRoot, name)
  const exists = await stat(paths.audio).then(() => true, () => false)
  if (!exists) throw new Error(`dsh-local-tts has no reference recording called ${name}`)
  return { audio: paths.audio, transcript: await readFile(paths.text, 'utf8').then(text => text.trim(), () => '') }
}