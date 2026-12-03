# Third-party code and models in the iPhone app

The iPhone app's own code is under Atelier's licence (PolyForm Noncommercial). It also contains or downloads the following.

## Code

| What | Where | Licence | Use |
|---|---|---|---|
| [mlx-swift-image](https://github.com/nordlate/mlx-swift-image) 0.3.0 (commit 1fe2dd1), `MLXImageCore` and `FluxKlein` targets, © 2026 Nordlate Oy | `ios/Vendor/mlx-swift-image` (vendored, with its `LICENSE` and `NOTICE`) | MIT | Runs FLUX.2 klein 4B on the phone (offline mode). Only change: `iOS 18` added to `platforms` in `Package.swift`. |
| [MFLUX](https://github.com/filipstrand/mflux), which mlx-swift-image ports | credited in `ios/Vendor/mlx-swift-image/NOTICE` | MIT | — |
| [MLX Swift](https://github.com/ml-explore/mlx-swift) 0.32.3, © 2023 ml-explore | Swift package dependency (not in the repo) | MIT | The array framework klein runs on. |

Checked and **not used**:
- [flux.swift](https://github.com/mzbac/flux.swift): GPL-3.0, which conflicts with Atelier's licence.
- [MobileDiffuser](https://github.com/nanguoyu/MobileDiffuser): MPL-2.0. Nothing is copied from it.

## Model weights (downloaded on the phone at the user's request, never bundled)

| Model | Source | Licence |
|---|---|---|
| FLUX.2 [klein] 4B, 4-bit | [mflux-community/flux2-klein-4b-mflux-q4](https://huggingface.co/mflux-community/flux2-klein-4b-mflux-q4) at revision `794cd15`, a quantized copy of [black-forest-labs/FLUX.2-klein-4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B) | Apache 2.0 |

The 9B klein is under the FLUX Non-Commercial License, and the app never downloads or loads it.
