# dsh-local-tts

Local speech synthesis for DSH. Replies are read with a model that runs on this machine, and the
weights never leave it.

One audio.cpp runtime serves every voice. It is compiled once, under a lock, and shared: preparing
two voices at the same time downloads both while a single compiler builds the binary one of them
needs. Nothing is downloaded and nothing is compiled until a voice is prepared.

## Voices

| Provider id | Model | Precision | Device |
|---|---|---|---|
| `local-qwen3-tts-1.7b-f16` | Qwen3-TTS 1.7B CustomVoice | FP16 | GPU |
| `local-qwen3-tts-1.7b-q8` | Qwen3-TTS 1.7B CustomVoice | Q8_0 | GPU |
| `local-qwen3-tts-0.6b-f16` | Qwen3-TTS 0.6B CustomVoice | FP16 | GPU |
| `local-qwen3-tts-0.6b-q8` | Qwen3-TTS 0.6B CustomVoice | Q8_0 | GPU |
| `local-cosyvoice3-f32` | CosyVoice3 0.5B | F32 | GPU |
| `local-cosyvoice3-q8` | CosyVoice3 0.5B | Q8_0 | GPU |
| `local-kokoro-82m-q8` | Kokoro 82M | Q8_0 | GPU |
| `local-kokoro-82m-cpu` | Kokoro 82M | Q8_0 | CPU |

## Which voices appear

Every entry is filtered before it is registered, so a machine never shows a voice it cannot run:

- A machine with no usable card keeps only the CPU voice.
- An Android host keeps only FP16 weights: its Vulkan driver has no integer dot product, and the
  quantised kernels misbehave there.
- An entry whose loading peak would not fit in 90% of the card is dropped rather than shown broken.
- `providers` in the configuration is a second filter: leaving an id out keeps it away even on a
  machine that could run it. An empty list means every voice the device can run.

Two voices of one model line share one download and one installed directory, so preparing `qwen3-tts-0.6b-f16`
after `qwen3-tts-0.6b-q8` fetches nothing.

## Preparation

`prepare()` runs in this order, and the order is the point:

1. Download and verify the weights for this voice's model line.
2. Take the runtime lock, waiting while another process holds it.
3. Compile audio.cpp for this machine's backend if the binary is not there yet.
4. Hand the voice to the shared runtime.

The weights come first because the download is the long pole: a second provider that waited for
the compiler before starting its own download would leave the link idle. The lock covers only the
compile, so a provider that finds the binary already built never waits at all.

## Running without a release yet

`releaseBaseUrl` ships as a placeholder, so every download is refused rather than pulled from
somewhere nobody vouched for. A machine whose archives are already on disk sets `offline: true`
and `dataRoot` to that directory; the weights are then checked in place and nothing is fetched.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `providers` | `[]` | Ids to register; empty means every voice the device can run |
| `defaultProvider` | `local-kokoro-82m-cpu` | Voice used when the read-aloud UI has not chosen one |
| `dataRoot` | `$DSH_HOME/local-tts` | Weights, compiled runtime and the build lock |
| `releaseBaseUrl` | placeholder | Release serving `runtime/assets.json` archives |
| `offline` | `false` | Archives are already on disk; nothing is downloaded |
| `vramOverrideBytes` | `0` | Device memory to assume instead of the probed figure |
| `downloadSegments` | `8` | Parallel range requests per archive |
| `buildJobs` | `8` | Compiler processes for the runtime build |
| `buildWaitMs` | `45 min` | Longest wait for another process's compile |
| `idleTimeoutMs` | `2 h` | Idle period before a resident model releases its memory |
| `synthesisThreads` | `4` | Threads the audio.cpp server may use |

`releaseBaseUrl` ships as a placeholder on purpose: startup refuses to download anything from it,
so a half-configured install fails loudly instead of fetching somebody else's archive.

## Pointing read-aloud at a local voice

The read-aloud bundle inserts the `text-to-speech` row with `defaultProvider: deepseek-tts`. Add a
patch that restates that row's config with one of the ids above:

```yaml
- id: text-to-speech
  name: '@deepseek-ai/dsh-text-to-speech'
  config:
    defaultProvider: local-qwen3-tts-0.6b-q8
```

The config is replaced wholesale, never merged, so every field the row needs has to be restated.

## What the plugin exposes to a settings surface

The read-aloud details page belongs to the official bundle, so it cannot gain a section from here.
The plugin publishes the data such a section needs instead:

```ts
import { currentVoicesStatus, watchVoicesStatus, rowReady } from 'dsh-local-tts'

const status = currentVoicesStatus()   // device, and one row per voice with state and reason
const stop = watchVoicesStatus(redraw) // fires on every preparation step
```

Each row carries the voice's device and precision, its byte sizes, whether this machine can run it,
why not when it cannot, and its preparation state — enough for a table with an install button, a
progress bar and a reason column.
## Things that bite

- **English text through Kokoro needs `libespeak-ng`** on the machine; without it the CPU build
  answers `Could not load eSpeak-ng`. Chinese works without it, because the package ships `g2p/zh.json`.
- **CosyVoice3 needs a reference recording.** Its only offered route is zero-shot cloning, so a
  provider for it cannot speak without one; prepare it only alongside a reference-voice workflow.
- **The clip comes back whole.** `/v1/audio/speech` answers with one WAV, so a segment's first audio
  arrives only after that segment is synthesised. The player still streams and still stays a segment
  ahead of the listener.
