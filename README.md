# dsh-local-tts

Local speech synthesis for DSH. Replies are read with a model that runs on this machine, and the
weights never leave it.

One audio.cpp runtime serves every voice. It is compiled once, under a lock, and shared: preparing
two voices at the same time downloads both while a single compiler builds the binary one of them
needs. Nothing is downloaded and nothing is compiled until a voice is prepared.

## Voices

| Provider id | Model | Precision | Device | Clone |
|---|---|---|---|---|
| `local-qwen3-tts-1.7b-f16` | Qwen3-TTS 1.7B CustomVoice | FP16 | GPU | yes |
| `local-qwen3-tts-1.7b-q8` | Qwen3-TTS 1.7B CustomVoice | Q8_0 | GPU | yes |
| `local-qwen3-tts-0.6b-f16` | Qwen3-TTS 0.6B CustomVoice | FP16 | GPU | yes |
| `local-qwen3-tts-0.6b-q8` | Qwen3-TTS 0.6B CustomVoice | Q8_0 | GPU | yes |
| `local-cosyvoice3-f32` | CosyVoice3 0.5B | F32 | GPU | yes |
| `local-cosyvoice3-q8` | CosyVoice3 0.5B | Q8_0 | GPU | yes |
| `local-kokoro-82m-q8` | Kokoro 82M | Q8_0 | GPU | no |
| `local-kokoro-82m-cpu` | Kokoro 82M | Q8_0 | CPU | no |

Clone means the model speaks with a reference recording you add on the settings page.

## Which voices appear

Every entry is filtered before it is registered, so a machine never shows a voice it cannot run:

- A machine with no usable card keeps only the CPU voice.
- An Android host keeps only FP16 weights: its Vulkan driver has no integer dot product.
- An entry whose loading peak would not fit in 90% of the card is dropped rather than shown broken.
- `providers` in the configuration is a second filter: leaving an id out keeps it away even on a
  machine that could run it. An empty list means every voice the device can run.

The settings page still lists a refused voice, with the reason, so a missing voice is explained.

## Settings

**Settings → 语音朗读** lists the voices, their preparation steps and their reference recordings.
It sits beside the official read-aloud page, not inside it: that page belongs to the read-aloud
bundle and cannot gain a section from another package.

## Preparation

`prepare()` runs in this order, and the order is the point:

1. Download and verify the weights for this voice's model line.
2. Take the runtime lock, waiting while another process holds it.
3. Compile audio.cpp for this machine's backend if the binary is not there yet.
4. Hand the voice to the shared runtime.

The weights come first because the download is the long pole: a second provider that waited for
the compiler before starting its own download would leave the link idle. The lock covers only the
compile, so a provider that finds the binary already built never waits at all.

## Reference recordings

A recording is stored as 16-bit mono 24 kHz WAV at `$DSH_HOME/local-tts/voices/<name>.wav` with the
words spoken in it beside it as `<name>.txt`. Every voice whose row accepts a clone shares the same
recordings, and choosing one in the settings page makes it a voice id of the form `clone:<name>`.

## Pointing read-aloud at a local voice

```yaml
- id: text-to-speech
  name: '@deepseek-ai/dsh-text-to-speech'
  config:
    defaultProvider: local-qwen3-tts-0.6b-q8
```

The read-aloud row replaces its config wholesale, so every field it needs has to be restated.

## Publishing the weights

`docs/UPLOAD.md` lists the release archives, how `runtime/assets.json` is filled from a published
release, and how the Typert artifacts are regenerated for a newer DSH.

## Licence

Apache License 2.0 — see `LICENSE` and `NOTICE`. Every component this project carries or fetches is
Apache-2.0 as well: audio.cpp and the four models (Qwen3-TTS, CosyVoice3, Kokoro) it downloads.
`THIRD_PARTY_NOTICES.md` lists them with their upstream sources; a published release carries those
licences alongside the archives.

## Things that bite

- **English text through Kokoro needs `libespeak-ng`.** Without it the CPU build answers
  `Could not load eSpeak-ng`; Chinese works without it.
- **The clip comes back whole.** `/v1/audio/speech` answers with one WAV, so a segment's first
  audio arrives only after that segment is synthesised.
