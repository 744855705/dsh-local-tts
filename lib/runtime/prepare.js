/**
 * Acquisition: what is on disk, what has to be downloaded, and in which order.
 *
 * The order is the whole point. Archives are pulled and verified before the runtime is compiled,
 * because the compile is a one-off that the machine may already be running and the download is the
 * long pole; a provider that waited for the compiler first would sit idle beside a link that is
 * doing the same work. Every provider of one model line shares this work through {@link acquire}.
 */
import { access, mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { assetFor, assetUrl } from "./assets.js";
import { extractTarZst } from "./archive.js";
import { downloadAsset } from "./download.js";
/** Where one model line's weights live. */
export function modelRoot(dataRoot, familyLine) {
    return join(dataRoot, 'models', familyLine);
}
/** Where archives are cached between download and expansion. */
export function archiveCache(dataRoot) {
    return join(dataRoot, '.cache');
}
/**
 * Whether every weight file of one provider is installed.
 * @param root - model line directory.
 * @param spec - provider whose files are checked.
 * @returns true when each file exists at its published size.
 */
export async function isInstalled(root, spec) {
    for (const file of spec.files) {
        const stats = await stat(join(root, file.name)).catch(() => undefined);
        if (stats === undefined || stats.size !== file.bytes)
            return false;
    }
    return true;
}
/**
 * The archive that carries one provider's weights.
 * @param spec - provider.
 * @returns archive name inside the manifest.
 */
export function archiveOf(spec) {
    return spec.archive ?? `${spec.line}-${spec.precision}.tar.zst`;
}
/**
 * Download, verify and expand one provider's weights.
 *
 * Both providers of one model line name the same archive, so a second preparation joins the first
 * transfer instead of repeating it.
 * @param input - provider, roots, manifest and cancellation.
 * @returns the directory holding the installed weights.
 */
export async function acquire(input) {
    const root = modelRoot(input.dataRoot, input.spec.line);
    if (await isInstalled(root, input.spec)) {
        input.onProgress?.({ phase: 'ready', completedBytes: input.spec.downloadBytes, totalBytes: input.spec.downloadBytes });
        return root;
    }
    const archive = archiveOf(input.spec);
    const record = assetFor(input.manifest, archive, input.offline);
    if (input.offline) {
        // Without a release the files had to be placed by hand; say so instead of half-installing.
        throw new Error(`dsh-local-tts has no ${archive} for ${input.spec.id}: place the archive in ${archiveCache(input.dataRoot)} or turn offline off`);
    }
    const cache = archiveCache(input.dataRoot);
    await mkdir(cache, { recursive: true });
    const target = join(cache, archive);
    const report = (progress) => {
        input.onProgress?.({ phase: 'download', ...progress });
    };
    await downloadAsset((name) => assetUrl(input.baseUrl, record.release, name === '' ? archive : name), target, record, {
        signal: input.signal, segments: input.downloadSegments, onProgress: report, timeoutMs: input.downloadTimeoutMs,
    });
    input.onProgress?.({ phase: 'extract', completedBytes: record.bytes, totalBytes: record.bytes });
    try {
        await rm(root, { recursive: true, force: true });
        // Every archive carries a top-level directory named after its model line, so the expansion
        // belongs one level up: unpacking into `root` would nest the archive's own `kokoro-82m/`
        // inside `models/kokoro-82m/` and leave the expected file a directory too deep.
        await extractTarZst(target, dirname(root));
    }
    finally {
        await rm(target, { force: true });
    }
    if (!(await isInstalled(root, input.spec))) {
        throw new Error(`dsh-local-tts archive ${archive} did not contain the files of ${input.spec.id}`);
    }
    input.onProgress?.({ phase: 'ready', completedBytes: input.spec.downloadBytes, totalBytes: input.spec.downloadBytes });
    return root;
}
/**
 * Whether a directory can be read at all; used by the settings page's first paint.
 * @param directory - candidate.
 * @returns true when it exists.
 */
export async function exists(directory) {
    return await access(directory).then(() => true, () => false);
}
