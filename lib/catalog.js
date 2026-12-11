/** The nine Qwen3-TTS built-in speakers; every precision of one checkpoint offers the same list. */
export const QWEN3_VOICES = [
    'vivian', 'serena', 'ono_anna', 'sohee', 'ryan', 'aiden', 'dylan', 'eric', 'uncle_fu',
];
/** The Kokoro voice packs offered: two English, eight Mandarin, all present in the published package. */
export const KOKORO_VOICES = [
    'af_heart', 'af_bella', 'zf_xiaobei', 'zf_xiaoni', 'zf_xiaoxiao', 'zf_xiaoyi',
    'zm_yunjian', 'zm_yunxi', 'zm_yunxia', 'zm_yunyang',
];
const QWEN3_LANGUAGES = ['zh', 'en', 'ja', 'ko', 'de', 'fr', 'ru', 'pt', 'es', 'it'];
const COSYVOICE_LANGUAGES = ['zh', 'en', 'ja', 'ko', 'de', 'es', 'fr', 'it', 'ru', 'yue'];
const KOKORO_LANGUAGES = ['en', 'zh', 'ja', 'es', 'fr', 'hi', 'it', 'pt'];
/** The read-aloud planner cuts at 30 seconds of speech, far below this ceiling. */
const MAX_CHARACTERS = 2_000;
/**
 * Device memory held while loading, as a multiple of the installed weights.
 *
 * A TTS package carries the talker, the codec and the decode buffers, so the peak sits above the
 * file size. The figure is rounded up to a whole 100 MB so the filter never accepts a card that only
 * just fails to hold the model.
 * @param bytes - installed weight size.
 * @returns the figure the filter compares against the card.
 */
export function requiredBytesFor(bytes) {
    const gib = 1024 ** 3;
    return Math.ceil(bytes * 1.35 / gib * 10) / 10 * gib;
}
/** Installed sizes of the CustomVoice checkpoints; both precisions ship the same nine speakers. */
const QWEN3_SIZES = {
    '1.7b': { f16: 4_179_155_488, q8: 2_817_055_200 },
    '0.6b': { f16: 2_157_329_440, q8: 1_710_439_392 },
};
/** Every provider, ordered so the settings page shows the preferred precision of each line first. */
export const PROVIDERS = [
    {
        id: 'local-qwen3-tts-1.7b-f16', task: 'tts', family: 'qwen3_tts', line: 'qwen3-tts-1.7b',
        precision: 'f16', device: 'gpu', label: 'Qwen3-TTS 1.7B FP16', languages: QWEN3_LANGUAGES,
        voices: QWEN3_VOICES, sampleRate: 24_000, maxCharacters: MAX_CHARACTERS,
        requiredBytes: requiredBytesFor(QWEN3_SIZES['1.7b'].f16), downloadBytes: QWEN3_SIZES['1.7b'].f16,
        platforms: ['desktop', 'android'],
        clone: true,
        files: [{ name: 'qwen3-tts-12hz-1.7b-customvoice-bf16.gguf', bytes: QWEN3_SIZES['1.7b'].f16, role: 'model' }],
    },
    {
        id: 'local-qwen3-tts-1.7b-q8', task: 'tts', family: 'qwen3_tts', line: 'qwen3-tts-1.7b',
        precision: 'q8_0', device: 'gpu', label: 'Qwen3-TTS 1.7B Q8_0', languages: QWEN3_LANGUAGES,
        voices: QWEN3_VOICES, sampleRate: 24_000, maxCharacters: MAX_CHARACTERS,
        requiredBytes: requiredBytesFor(QWEN3_SIZES['1.7b'].q8), downloadBytes: QWEN3_SIZES['1.7b'].q8,
        platforms: ['desktop'],
        clone: true,
        files: [{ name: 'qwen3-tts-12hz-1.7b-customvoice-q8_0.gguf', bytes: QWEN3_SIZES['1.7b'].q8, role: 'model' }],
    },
    {
        id: 'local-qwen3-tts-0.6b-f16', task: 'tts', family: 'qwen3_tts', line: 'qwen3-tts-0.6b',
        precision: 'f16', device: 'gpu', label: 'Qwen3-TTS 0.6B FP16', languages: QWEN3_LANGUAGES,
        voices: QWEN3_VOICES, sampleRate: 24_000, maxCharacters: MAX_CHARACTERS,
        requiredBytes: requiredBytesFor(QWEN3_SIZES['0.6b'].f16), downloadBytes: QWEN3_SIZES['0.6b'].f16,
        platforms: ['desktop', 'android'],
        clone: true,
        files: [{ name: 'qwen3-tts-12hz-0.6b-customvoice-bf16.gguf', bytes: QWEN3_SIZES['0.6b'].f16, role: 'model' }],
    },
    {
        id: 'local-qwen3-tts-0.6b-q8', task: 'tts', family: 'qwen3_tts', line: 'qwen3-tts-0.6b',
        precision: 'q8_0', device: 'gpu', label: 'Qwen3-TTS 0.6B Q8_0', languages: QWEN3_LANGUAGES,
        voices: QWEN3_VOICES, sampleRate: 24_000, maxCharacters: MAX_CHARACTERS,
        requiredBytes: requiredBytesFor(QWEN3_SIZES['0.6b'].q8), downloadBytes: QWEN3_SIZES['0.6b'].q8,
        platforms: ['desktop'],
        clone: true,
        files: [{ name: 'qwen3-tts-12hz-0.6b-customvoice-q8_0.gguf', bytes: QWEN3_SIZES['0.6b'].q8, role: 'model' }],
    },
    {
        id: 'local-cosyvoice3-q8', task: 'tts', family: 'cosyvoice3', line: 'cosyvoice3',
        precision: 'q8_0', device: 'gpu', label: 'CosyVoice3 0.5B Q8_0', languages: COSYVOICE_LANGUAGES,
        voices: ['cosyvoice3'], sampleRate: 24_000, maxCharacters: MAX_CHARACTERS,
        requiredBytes: requiredBytesFor(2_257_658_336), downloadBytes: 2_257_658_336,
        platforms: ['desktop', 'android'],
        clone: true,
        files: [{ name: 'cosyvoice3-q8_0.gguf', bytes: 2_257_658_336, role: 'model' }],
    },
];
/**
 * Voices kept in the tree but no longer offered.
 *
 * Kokoro is a CPU-native family, and audio.cpp fixes its backend for the whole process — so it only
 * runs when the runtime is started with `backend: cpu`, which the engine can do, but the machine
 * that reported this had it fail even so. Kept rather than deleted so restoring it is a move back
 * into {@link PROVIDERS}; nothing iterates this list, so its entries are never registered, never
 * downloaded and never shown.
 */
export const RETIRED_PROVIDERS = [
    {
        id: 'local-kokoro-82m-cpu', task: 'tts', family: 'kokoro_tts', line: 'kokoro-82m',
        precision: 'q8_0', device: 'cpu', label: 'Kokoro 82M Q8_0', languages: KOKORO_LANGUAGES,
        voices: KOKORO_VOICES, sampleRate: 24_000, maxCharacters: MAX_CHARACTERS,
        requiredBytes: 0, downloadBytes: 189_550_976,
        platforms: ['desktop'],
        clone: false,
        archive: 'kokoro-82m-q8.tar.zst',
        files: [{ name: 'kokoro-82m-q8_0.gguf', bytes: 189_550_976, role: 'model' }],
    },
];
/**
 * One catalogue entry by id.
 * @param id - registered id.
 * @returns the entry.
 */
export function findProvider(id) {
    const spec = PROVIDERS.find(entry => entry.id === id);
    if (spec === undefined)
        throw new Error(`dsh-local-tts catalogue has no provider ${id}`);
    return spec;
}
/**
 * Whether a string names a registered provider.
 * @param value - candidate id.
 * @returns true when the catalogue has it.
 */
export function isProviderId(value) {
    return PROVIDERS.some(spec => spec.id === value);
}
/**
 * Every entry of one model line, most precise first.
 * @param line - model line such as `qwen3-tts-0.6b`.
 * @returns the entries that share it.
 */
export function providersOfLine(line) {
    return PROVIDERS.filter(spec => spec.line === line);
}
/**
 * Apply the two filters a voice has to pass.
 *
 * The device decides what it can run; the configuration decides what the user wants listed. Both are
 * needed: a card that cannot hold a model must not offer it, and a user who named a subset must not
 * have the rest appear because the card could run them.
 * @param configured - ids from the configuration, or none to accept everything the device can run.
 * @param shown - entries the device can run.
 * @returns the entries to register, in catalogue order.
 */
export function registeredProviders(configured, shown) {
    const wanted = configured.length === 0 ? undefined : new Set(configured);
    return shown.filter(spec => wanted === undefined || wanted.has(spec.id));
}
