# Backlog

Feature requests and ideas, newest first within each section. The owner adds requests here (or asks an agent to);
agents keep the status current. Statuses: **Requested** · **Planned** · **In progress** · **Done** (with commit).
Design ideas from the review live on the Claude Design canvas *DeNoir Studio — Mac and iPhone app design* (page Review &
ideas); a design idea that gets picked moves here.

## Image tools

| # | Request | Status | How (proposed) | Needs |
|---|---|---|---|---|
| 8 | **Avatars v2**: avatars from group photos (find the people, "which one?", cut out with background removed; an avatar is one person) and **several avatars (up to 3) in one picture, video or photo edit** | **Planned** (2026-12-05, plan in [AVATARS.md](AVATARS.md#version-2-plan-requested-2026-12-05-not-built-yet)) | `POST /api/avatars/detect` (all faces, grouped by likeness), BiRefNet cut-out onto grey; `params.avatars: [ids]` (max 3, measured first), per-face face lock, photo edit + avatars | nothing new: BiRefNet is on main |
| 7 | **Avatars**: a reusable person ("generate videos or sceneries with that exact person") | **Done** (branch avatars-480991, to merge) | Qwen-Image 2.1 edit with the avatar's front portrait as image 1 (face match 0.84 vs 0.45 from a description, 20 scenes; 0.87 end to end), FaceFusion lock on every frame (video 0.47 → 0.90), ArcFace likeness score; Avatars screen, picker on Image and Video, API `/api/avatars` + `params.avatar`, MCP `create_avatar`. Research and numbers: [AVATARS.md](AVATARS.md). iPhone: picker + `params.avatar` | nothing new: same weights, FaceFusion optional |
| 6 | **Original shape**: a video from a start image keeps that image's shape ("now I have 16:9 but the photo was 3:4"), and so does image to image | **Done** (branch video-original) | *Original* chip on Video's and Image's Shape when a start image is set, chosen as soon as one is added; API `params.shape: "original"` (server sizes it, `engines.fit`), MCP: an `image_path` without width/height. iPhone: send `shape: "original"` with a start image | nothing new |
| 5 | **Use a result in another mode**: an image becomes a video's start image, a start image to refine in Image, or a Face Swap target | **Done** | `POST /api/jobs/{id}/use` copies the result into uploads; *Animate in Video · Refine in Image · Face Swap target* on the canvas (hover) and in the preview. iPhone: *Animate in Video · Refine in Image* in the result detail (DeNoir-Studio-iOS bcff99e; offline Refine waits for klein image-to-image) | nothing new |
| 4 | **Re-generate with more info** ("same, but at night", "add a hat"), **edit your own photo** ("change her jacket to a red raincoat") | **Done** (photos; image commit 5513372; results: branch edit-result) | *Start from a photo* on the Image screen (API `params.edit_image`, MCP `edit_path`): mflux `QwenImage21Edit` on the installed Qwen-Image 2.1 / Turbo weights, keeps person, pose and background; results marked *Edited*. *Edit in Image* on any image result (canvas, preview, Gallery) puts it in *Start from a photo* through `/use` and focuses *What to change*; an edited result can be edited again. *Refine in Image* stays: plain image to image that redraws the whole picture. M5 Ultra, bf16: 40 steps at 896×1184 ≈ 43 s (63 s with the model load from cache), GPU peak ≈ 54 GB; the engine holds one copy (text-to-image or edit) and swaps on a mode change. Later: iPhone field | nothing new: same weights (Apache 2.0), no download |
| 3 | **Upscale** an image (and later video) | **Done** (images) | SeedVR2 7B via mflux (`engines/mlx_upscale.py`): *Upscale ×2 / ×4* on any image result; a new result in the Image strip and Gallery (badge *Upscaled ×2*), long side ≤ 4096 px | SeedVR2 7B, 17 GB, Apache 2.0. Later: video upscaling (SeedVR2 does video too) |
| 2 | **Extend** (outpaint) a picture to a wider or taller shape | Requested | FLUX Fill (mflux `flux/variants/fill`) or Qwen Edit with a padded canvas and a mask; UI: pick a target shape, the result fills the new area | model choice: FLUX.1 Fill [dev] is **non-commercial** (fits DeNoir Studio's licence, but check), Qwen Edit avoids a second model family |
| 1 | **Remove background** from a result (transparent PNG) | **Done** (branch remove-bg) | BiRefNet (MIT; RMBG-2.0 skipped: CC BY-NC) on MPS, network vendored in `engines/birefnet_arch.py` (no remote code, no new dependency): *Remove background* on any image result, a full-resolution PNG with alpha on a checkerboard, badge *Background removed*. API `kind: "remove_background"`, model `birefnet`. iPhone: send that job with an uploaded image (no MCP tool, like Upscale) | BiRefNet, 0.44 GB, MIT |

**Suggested order:** 3 Upscale (one model, one button, big visible win) → 1 Remove background (small model) →
4 Edit (unlocks 2 Extend with the same model) → 2 Extend.

## Open (from earlier work)

- **iPhone offline mode**: built (FLUX.2 klein 4B on the phone, loaded in stages), not yet confirmed on the real iPhone. Needs the owner to run one generation on the device.
- **Design iterations**: pick review notes or ideas on the design canvas; redesigns go next to today's screens.
- **Promo material**: hero banner, iPhone frames, social cards, a short capture of the live preview (see the canvas's promo note).
