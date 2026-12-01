# Third-party notices

dsh-local-tts ships no model weights. It downloads them from a release you publish, and it
compiles a speech runtime from source on the machine that runs it. The licences below are why this
project is Apache-2.0: every component it carries or fetches is Apache-2.0, so the same licence
applies to the whole, and the obligations are the ones Apache-2.0 already imposes.

## The runtime it compiles

| Component | Licence | Where |
|---|---|---|
| audio.cpp (ShugoAI LLC) | Apache-2.0 | `audio.cpp-source.zip`, published beside the weights |
| ggml | MIT | vendored inside the audio.cpp source archive |

The source archive carries its own `LICENSE`; `docs/UPLOAD.md` explains how it is published and
which version it must be pinned to.

## The weights it downloads

| Model | Upstream | Licence | Commercial use |
|---|---|---|---|
| Qwen3-TTS 1.7B CustomVoice | [Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice) | Apache-2.0 | yes |
| Qwen3-TTS 0.6B CustomVoice | [Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice) | Apache-2.0 | yes |
| CosyVoice3 0.5B | [FunAudioLLM/Fun-CosyVoice3-0.5B-2512](https://huggingface.co/FunAudioLLM/Fun-CosyVoice3-0.5B-2512) | Apache-2.0 | yes |
| Kokoro 82M | [hexgrad/Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) | Apache-2.0 | yes |

The GGUF packages are conversions made by [audio-cpp/audio.cpp-gguf](https://huggingface.co/audio-cpp/audio.cpp-gguf)
and [estebanstifli/audio.cpp-gguf](https://huggingface.co/estebanstifli/audio.cpp-gguf) from those
upstream checkpoints. Each licence travels with the weights: whoever publishes a release carries
the upstream licence and notice alongside it, and a user who installs a voice is expected to keep
them with the model files.

## The DeepSeek Harness

dsh-local-tts is a plugin, not a fork. It links against the published packages of
DeepSeek Harness at run time and ships none of their code.

