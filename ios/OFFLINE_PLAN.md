# Offline mode for the iPhone app: plan

Status: plan only, nothing built. Written 2026-12-03 after checking current options (sources at the end).
Goal: when no Atelier server can be reached, the phone makes images itself.

## 1. What fits on the iPhone Duo

We could not read the Duo's RAM from the device, so we assume an iPhone 17 Pro–class phone with 8–12 GB.
iOS kills an app well before it uses all of that. The design budget is a **peak of about 4 GB**. The
`increased-memory-limit` entitlement gives extra headroom, but we have to check that a Personal Team can use it.

| Candidate (checked) | Runs via | Peak memory / speed on iPhone (reported) | Quality | Licence |
|---|---|---|---|---|
| **FLUX.2 [klein] 4B, 4-bit** | MLX Swift or Core ML | ~3.5 GB peak (iPhone 16 Pro, MLX); 11–18 s warm at 512², 4 steps (iPhone 17, Core ML); first run ~2 min (compile) | Best that fits; also edits from a start image | **Apache 2.0** (the 9B klein is non-commercial: not that one) |
| Z-Image Turbo, 4-bit | MLX Swift | 6B: no iPhone benchmark found; likely over the budget | Very good | Apache 2.0 |
| FLUX.1 [schnell], 4-bit | MLX / Draw Things | ~35 s at 768² on iPhone 17 Pro (Draw Things); 12B, tight on memory | Good, older | Apache 2.0 |
| SD 1.5 / SD-Turbo, palettized | Apple `ml-stable-diffusion` (Core ML) | ~1.5–2 GB; a few seconds | Clearly worse than the Mac | SD 1.5: CreativeML OpenRAIL-M; SD/SDXL-Turbo: Stability non-commercial community |
| SDXL / SDXL-Turbo, quantized | Core ML | Heavy; works with quantization | OK | SDXL-Turbo: non-commercial |
| Apple Image Playground | System sheet only | — | Stylized; photoreal arrives with the new API | Apple; **`ImageCreator` (the code API) stops working in iOS 27**, so only the system sheet is left. It doesn't fit Atelier's form. |
| Qwen-Image, LTX video, Wan | — | 20B+ parameters or video models: do not fit | — | — |

**Recommendation: FLUX.2 [klein] 4B, 4-bit, on MLX Swift.** It is the newest model that fits, the only one with
image editing, it uses Apache 2.0 (no conflict with Atelier's PolyForm Noncommercial), and two independent
projects run it on iPhones. Use `mlx-swift-image` / MobileDiffuser as references, but check their own licences
before copying any code.

**Video: no.** The only on-device text-to-video is research code (MOVD / On-device Sora: Open-Sora on an iPhone
15 Pro). It makes short, low-resolution clips in minutes, and the quality is far below the Mac's LTX/Wan. Offline,
the Video screen offers **"Queue for the Mac"**: the job waits on the phone and is sent when the Mac is back.

## 2. Switching

- **Auto-detect:** if `/api/info` fails for about 5 s (Bonjour finds nothing, or the request times out), a
  banner says *"Mac not reachable: Generate on iPhone?"*. Nothing switches silently.
- **Manual toggle:** in the Servers list, an "On this iPhone" row sits next to the Macs. Picking it is the
  toggle; it stays picked until you choose a Mac again.
- **Engine shown on each result:** a small "iPhone" or "Mac" badge on gallery tiles, and *Made on: iPhone ·
  FLUX.2 klein 4B* in Details.

## 3. Model download and storage

- Download is opt-in, from the "On this iPhone" row, with the size shown first. The 4-bit klein 4B with its
  text encoder and VAE is about 4–5 GB.
- Wi-Fi only by default; a switch allows cellular. Downloads run in the background and can resume.
- Models are stored in Application Support and excluded from iCloud backup. A *Delete model* button shows the
  space it frees.
- Battery and heat: one 4-step 512² image costs roughly the energy of a short video call, so a few per minute is
  fine. Long batches will heat the phone, and iOS slows it down.
  - Watch the phone's temperature: at *serious*, pause between images and say so; at *critical*, stop.
  - In Low Power Mode, warn before starting.
  - Limit offline runs to 4 images.

## 4. Offline vs the Mac

| | Mac | iPhone offline |
|---|---|---|
| Image from text | All models, up to 2K+ | klein 4B, up to ~1 MP (512–1024) |
| Image from a start image / edit | Yes | Yes (klein supports it) |
| Video | Yes | No: queued for the Mac |
| Face swap | Mac app only | No (also not in the remote app) |
| Batch size / queue | Large, parallel | ≤4, one at a time |
| Samples, Monitor | Yes | Samples yes (bundled list); Monitor shows the phone's own memory and heat |

## 5. Sync: recommended way

**Offline results stay on the phone, and are uploaded to the Mac's Gallery automatically the next time that Mac
is connected.**
- Each result is marked "synced" once the Mac confirms it, and the phone keeps its copy.
- Needs one new Mac endpoint, `POST /api/jobs/import`: files plus params, saved as a finished job with
  `engine: "iphone"`. It goes on the LAN allowlist, behind the same key.
- Why this way: the Mac's Gallery stays the single complete history. Nothing is lost if the phone is wiped, and
  there are no two-way merges (the Mac never pushes deletions back to the phone).

## 6. Effort and phases

| Phase | What | Effort |
|---|---|---|
| **1: first value** | klein 4B text-to-image on the phone: model download/delete, the "On this iPhone" row, the engine badge, a local gallery. | ~1 week |
| 2 | Start image / edit, heat and battery guards, offline queue for videos (sent when the Mac returns) | ~3–4 days |
| 3 | Sync to the Mac (`/api/jobs/import` + uploader + tests), auto-detect banner | ~3 days |
| 4 (optional) | A second, smaller model for speed (SD-Turbo-class), if klein feels slow | ~2 days |

**Risks**
- The Duo's real memory limit: test early on the device.
- First-run compile time, about 2 minutes.
- Whether a Personal Team can use the increased-memory entitlement.
- The MLX Swift ports are young (hobby projects, not Apple's).

## Sources checked (2026-12)
FLUX.2 klein ([BFL blog](https://bfl.ai/blog/flux2-klein-towards-interactive-visual-intelligence), [model page](https://bfl.ai/models/flux-2-klein)) ·
[mlx-swift-image](https://github.com/nordlate/mlx-swift-image) · [MobileDiffuser](https://github.com/nanguoyu/MobileDiffuser) ·
[sdxl-coreml-test (iPhone 17 timings)](https://github.com/lube8163-lab/sdxl-coreml-test) · [DiffusionKit](https://github.com/argmaxinc/DiffusionKit) ·
[flux.swift](https://github.com/mzbac/flux.swift) · [mflux](https://github.com/filipstrand/mflux) ·
[Draw Things on iPhone 17 Pro](https://releases.drawthings.ai/p/iphone-17-pro-doubles-ai-performance) ·
[Z-Image Turbo README](https://huggingface.co/webnn/Z-Image-Turbo/blob/main/README.md) ·
[SDXL-Turbo card](https://huggingface.co/stabilityai/sdxl-turbo) · [Stability licences](https://stability.ai/license) ·
[ImageCreator deprecation](https://developer.apple.com/news/?id=dz9wvq0r) · [Image Playground docs](https://developer.apple.com/documentation/imageplayground) ·
[MOVD (on-device video)](https://github.com/eai-lab/MOVD) · [On-device Sora](https://pith.science/paper/2502.04363)
