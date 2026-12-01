/** Shared internal vocabulary: precision, task, device kinds and the Remote-facing wire types. */

/** Weight precision of one GGUF package. */
export type Precision = 'f16' | 'q8_0' | 'f32'

/** Which audio task a provider performs. */
export type Task = 'tts' | 'asr'

/** Where a provider's weights execute; `cpu` is the backend every machine can run. */
export type DeviceKind = 'gpu' | 'cpu'

/** Operating-system family a provider is offered on. */
export type HostPlatform = 'desktop' | 'android'

/** Ordered resource-preparation operations the settings page renders. */
export type PrepareStepKind = 'check' | 'model' | 'verify' | 'load'

/** One Host-owned operation; only the running state has a live elapsed clock. */
export interface PrepareStep {
  readonly kind: PrepareStepKind
  readonly status: 'pending' | 'running' | 'complete' | 'failed' | 'cancelled'
  /**
   * Bytes carried by this step, when it downloads something. Two steps run at once — the weights
   * and the runtime source — so each draws its own bar rather than sharing one phase-level total.
   */
  readonly completedBytes?: number
  readonly totalBytes?: number
  /** Sub-operation this step is in, when the kind alone is too coarse (e.g. `compile`). */
  readonly note?: string
}

/**
 * Where a provider is in its preparation.
 *
 * Byte totals describe the download and never estimate a percentage of the installation, because a
 * compression ratio is not a progress figure.
 */
export type PrepareState =
  | { readonly phase: 'unprepared'; readonly steps?: readonly PrepareStep[] }
  | { readonly phase: 'checking' | 'extracting' | 'verifying' | 'loading'; readonly step?: PrepareStepKind; readonly startedAt?: number; readonly steps?: readonly PrepareStep[]; readonly note?: string }
  | { readonly phase: 'downloading'; readonly resource: string; readonly completedBytes: number; readonly totalBytes?: number; readonly step?: PrepareStepKind; readonly steps?: readonly PrepareStep[] }
  | { readonly phase: 'ready' | 'cancelled'; readonly steps?: readonly PrepareStep[] }
  | { readonly phase: 'failed'; readonly message: string; readonly steps?: readonly PrepareStep[] }

/**
 * One row of the settings page, as the browser receives it.
 *
 * The same row is produced for voices this device refused, so a missing voice is explained instead of
 * silently absent.
 */
export interface VoiceRowView {
  readonly id: string
  readonly label: string
  readonly model: string
  readonly precision: string
  readonly device: DeviceKind
  readonly languages: readonly string[]
  readonly voices: readonly string[]
  /** Bytes on disk once installed. */
  readonly downloadBytes: number
  /** Device memory the voice needs while loading; zero on the CPU. */
  readonly requiredBytes: number
  /** Whether this machine can run the voice and it is registered. */
  readonly runnable: boolean
  /** Whether an installed voice is usable right now. */
  readonly ready: boolean
  /** Why the row cannot run here, in the language of the filter that rejected it. */
  readonly reason?: string
  /** Whether the model accepts a reference recording as a voice. */
  readonly clone: boolean
  readonly state: PrepareState
  /** Whether this voice is the configured default for the read-aloud UI. */
  readonly selected: boolean
}

/** A reference recording a cloning model speaks with. */
export interface ReferenceVoice {
  /** Name the user gave it; the voice id is `clone:<name>`. */
  readonly name: string
  /** Seconds of audio kept. */
  readonly seconds: number
  /** Words spoken in the recording, used when the model needs them. */
  readonly transcript: string
  /** ISO timestamp of the upload. */
  readonly addedAt: string
}

/** Everything the settings page renders, in one consistent observation. */
export interface VoiceCatalogView {
  /** Backend the runtime was built for, and how much device memory a model may use. */
  readonly device: { readonly backend: string; readonly usableBytes: number; readonly name: string }
  readonly voices: readonly VoiceRowView[]
  /** Reference recordings, usable by every voice whose row has `clone`. */
  readonly references: readonly ReferenceVoice[]
}

/** One voice and the recordings it may speak with. */
export interface VoiceSelection {
  readonly providerId: string
  /** A built-in voice id, or `clone:<name>` for a reference recording. */
  readonly voice: string
}
