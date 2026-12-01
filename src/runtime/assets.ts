/**
 * Published archives: what a provider downloads and how it is proven correct.
 *
 * `runtime/assets.json` is written by the release step, not by hand, so the digests in it are the
 * ones the upload produced. A record without a digest is refused rather than trusted: an
 * unverifiable download is a supply-chain risk, and a placeholder digest fails at prepare time
 * instead of fetching an archive nobody vouched for.
 */
import { readFileSync } from 'node:fs'

/** One published archive. */
/** One piece of an archive a release hosts in several files. */
export interface AssetPart {
  readonly name: string
  readonly sha256: string
  readonly bytes: number
}

export interface AssetRecord {
  /** Digest of the joined archive; `bytes` is the size that digest covers. */
  readonly sha256: string
  readonly bytes: number
  /** Release tag under the base URL; absent means the base URL's own release. */
  readonly release?: string
  /**
   * Pieces to download and concatenate, in order.
   *
   * GitHub caps a release asset at 2 GiB, so an archive larger than that is published as parts; the
   * joined file must still match `sha256` and `bytes`, which is what proves the parts belong
   * together and arrived complete.
   */
  readonly parts?: readonly AssetPart[]
}

/** The manifest file, keyed by archive name. */
export interface AssetManifest {
  readonly version: number
  readonly files: Readonly<Record<string, AssetRecord>>
}

/** Name of the runtime source archive inside the manifest. */
export const RUNTIME_SOURCE_ARCHIVE = 'audio.cpp-source.zip'

/**
 * Whether a digest is a real one rather than the placeholder the release step replaces.
 * @param value - digest from the manifest.
 * @returns true when it is 64 hexadecimal characters.
 */
function isDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value)
}

/**
 * Read and validate the manifest that ships beside the compiled plugin.
 * @param packageRoot - directory holding `runtime/`.
 * @returns the parsed manifest.
 * @throws when the file is unreadable or malformed.
 */
export function loadManifest(packageRoot: string): AssetManifest {
  const path = new URL('runtime/assets.json', `file://${packageRoot.replace(/\/?$/u, '/')}`)
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<AssetManifest>
  if (parsed.version !== 1 || parsed.files === undefined) {
    throw new Error('dsh-local-tts runtime/assets.json is not a v1 manifest')
  }
  return { version: 1, files: parsed.files }
}

/**
 * The record for one archive.
 * @param manifest - parsed manifest.
 * @param name - archive name.
 * @returns its record.
 * @throws when the archive is not published, so prepare fails before downloading anything.
 */
export function assetFor(manifest: AssetManifest, name: string, offline = false): AssetRecord {
  const record = manifest.files[name]
  if (offline) {
    // Nothing is fetched in this mode, so the downloader only needs a shape to compare against; a
    // missing archive is caught by the installed-file check that follows.
    return record ?? { sha256: '0'.repeat(64), bytes: 0 }
  }
  if (record === undefined) {
    throw new Error(`dsh-local-tts does not publish ${name} yet: the release that carries it has not been built`)
  }
  if (!isDigest(record.sha256)) {
    throw new Error(`dsh-local-tts has no digest for ${name} yet: fill runtime/assets.json from the release upload`)
  }
  return record
}

/**
 * Absolute URL of one archive or one of its parts.
 *
 * Deliberately takes the resolved release rather than looking the name up: a part name
 * (`x.tar.zst.part00.bin`) lives inside its archive's `parts` array, not under a top-level key, so
 * resolving by name would report a published part as unpublished. The caller has already validated
 * the archive through {@link assetFor}.
 * @param baseUrl - release base URL from the configuration.
 * @param release - release tag the asset lives under; absent means the base URL's own release.
 * @param name - archive or part name.
 * @returns the download URL.
 */
export function assetUrl(baseUrl: string, release: string | undefined, name: string): string {
  const root = baseUrl.replace(/\/+$/u, '')
  if (release === undefined) return `${root}/${name}`
  return `${root}/../${release}/${name}`
}