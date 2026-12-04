# Avatars

A reusable person: made once (drawn from a description, or from your own photos of a fictional or consenting person),
then put into any image or video with the same face. This file is the research behind it, the measurements, and the
design as built (`atelier/avatars.py`).

## The answer in one paragraph

**Qwen-Image 2.1's own edit pipeline with ONE reference picture** (the avatar's front portrait as "image 1", the
user's prompt as the scene) keeps the person: mean face match **0.84** over 20 varied scenes, every one above 0.66,
against **0.45** for a detailed description alone. It needs no training and no extra model, and costs ~1 s more per
image than text to image. Three reference pictures score the same but make Qwen draw **two or three copies of the person**
in most scenes, so only the first reference anchors the edit. **FaceFusion** afterwards (the "face lock") barely moves
images that already started from the reference (0.84 → 0.83 mean, worst case 0.67 → 0.71) and cannot rescue
images that did not (0.45 → 0.60). It is on by default because of video: LTX-2.5 drifts away from the start frame's face (0.47 for a 4 s clip), and the lock on every frame brings it back to 0.90.
A per-avatar **LoRA** is not needed for this bar and cannot be trained with the installed mflux; it stays a later option.

## What the models offer (checked in the installed code, mflux 0.24.0, 2026-12-04)

| Option | Status on this Mac | Verdict |
|---|---|---|
| Reference conditioning in Qwen-Image 2.1 edit | `QwenImage21Edit.generate_image(image_paths=[...])`, up to 10 references (`MAX_REFERENCES`), each resized to the `output_resolution` pixel budget; width/height of the output set independently; text to image with no reference works in the same object (no reload) | **Use it.** One reference at a 512 px budget, output at the size asked |
| LoRA per avatar on Qwen-Image 2.1 | Loading works (`lora_paths`, PEFT/diffusers formats). **Training does not**: `mflux-train` has adapters for Z-Image, FLUX.2, Krea 2 and ERNIE only; the qwen21 README says "Training is not implemented for this variant" | Not now. Would need our own ~150-line `TrainingAdapter` (the Z-Image one is the template) and ~1 h per avatar; only worth it if reference editing falls short, which it does not |
| IP-Adapter / face-ID adapter for Qwen-Image 2.1 | None published (a 2026-09 community LoRA pack has an anime-identity LoRA, a training experiment; the "Consistency LoRA" keeps edit framing, not faces) | Not available |
| FaceFusion as a final lock | `facefusion.py headless-run` with several `--source-paths` (identity averaged), hyperswap_1a_256 + face enhancer; ~6 s per image, CoreML | **Option, on by default.** Small gain on images that start from the reference, the safety net for video |
| Character sheet | Drawn once per avatar: front portrait (text to image), then a three-quarter view and a full body edited from it. Self-match of the views to the avatar: 0.83–0.93 | **Use it** as the avatar's references: the front one anchors edits, all three feed the face lock and the score |
| LTX-2.5 image to video from an avatar start frame + FaceFusion on frames | The start frame is an avatar image at the video's shape; LTX animates it; FaceFusion swaps every frame | **Use it** (measurements below, from the end-to-end run) |

## How it was measured

- Two fictional people drawn by the app from descriptions (Mira, early 30s; Tomas, late 40s) with Qwen-Image 2.1
  (40 steps): front portrait, three-quarter view, full body. They score 0.22 against each other.
- Ten varied scenes each (beach at sunset, office, rainy night street full body, mountain hike laughing, kitchen,
  close-up in a wheat field, café side view, snowy street, stage with a microphone, park bench with glasses).
- Qwen-Image 2.1 **Turbo** (8 steps, 896×1152, same seed per scene across options) for the sweep; 20 images per option.
  - **A** text to image with the full description in the prompt;
  - **B** edit with the front portrait as image 1 (512 px budget);
  - **C** edit with all three views as images 1–3 (512 px budget);
  - **AL, BL, CL**: the same images after the FaceFusion lock with all three views as sources.
- Score: cosine similarity of ArcFace embeddings (`arcface_w600k_r50`, the recogniser FaceFusion ships, via
  `atelier/engines/face_embed.py`) of the largest face against the mean embedding of the avatar's three views.
  Same person ≳ 0.5; different people here 0.16–0.19 on average.
- **Bias, stated plainly:** FaceFusion's hyperswap is conditioned on that same ArcFace embedding, so scores after the
  lock overstate the likeness. The fair comparison is A vs B vs C (no swap). The contact sheets (`build/avatars/`) were
  checked by eye as well, and that is how C's duplicated people were caught: the score only looks at the largest face.

## Results (Turbo sweep, 20 images per option)

| Option | Mean | Median | Worst | ≥ 0.5 | Other person | Time per image | By eye |
|---|---|---|---|---|---|---|---|
| A description only | 0.45 | 0.39 | 0.29 | 45 % | 0.16 | 7.6 s | a look-alike at best; Tomas is a different man in every scene |
| **B one reference** | **0.84** | **0.86** | **0.67** | **100 %** | 0.18 | 8.0 s | **the same person in every scene**; clothes sometimes copy the reference's black t-shirt (fixed in the prompt, below) |
| C three references | 0.83 | 0.84 | 0.60 | 100 % | 0.19 | 9.2 s | **two or three copies of the person** in 15 of 20 images: unusable |
| AL A + lock | 0.60 | 0.64 | 0.29 | 70 % | 0.18 | +5.9 s | the lock cannot fix a different head, hair or build |
| BL B + lock | 0.83 | 0.85 | 0.71 | 100 % | 0.18 | +5.6 s | hard to tell from B; slightly smoother skin (face enhancer); lifts the worst small faces (rainy night 0.67 → 0.71/0.77) |
| CL C + lock | 0.82 | 0.83 | 0.65 | 100 % | 0.19 | +6.4 s | still copies |

The lowest B scores are the hardest scenes: a small face at night under an umbrella (0.67), a side view in a café
(0.72–0.77), laughing on a hike (0.79–0.81). Memory: 45.6 GB peak (Turbo or base, edit pipeline, bf16).
Base model (40 steps) timings: 65 s for a 896×1152 portrait from text, 39 s for an edit from one reference.

**Prompt fix for leaking clothes.** B's prompt now ends with "Their clothing, pose and background follow this
description, not image 1. One person." (`avatars.scene_prompt`). The end-to-end run below uses it.

## End-to-end run (the app's API, Qwen-Image 2.1 base, 40 steps, face lock on)

A new fictional avatar, Elena, drawn from one description (long black ponytail, scar through the right eyebrow, gap
between the front teeth): 146 s for the three references. Then five scenes at 896×1152, one job each
(`build/avatars/e2e-images.jpg`):

| Scene | Likeness | Time |
|---|---|---|
| cycling along an Amsterdam canal, yellow raincoat, full body | 0.87 | 44 s |
| barista behind a coffee bar, brown apron | 0.88 | 42 s |
| bouldering wall, looking down over the shoulder | 0.81 | 41 s |
| candlelit dinner, green evening dress, close-up | 0.91 | 42 s |
| train window at golden hour, headphones | 0.85 | 41 s |

Mean 0.87 (the prompt fix kept every outfit the scene named; where a scene names none, she keeps the reference's black
t-shirt, which reads as her own look). Each time includes the ~6 s face lock. The scar and the ponytail are in every
picture.

**Video** (LTX-2.5 Quality, 4 s at 1280×704, the start frame drawn from the avatar; `build/avatars/e2e-video-*`):
"she walks along a beach at sunset, the wind moves her ponytail, she turns to the camera and smiles". Same start frame
and seed with and without the lock; score = 8 frames sampled, frames without a face (her back) skipped:

| | Likeness (mean) | Per face frame | Time |
|---|---|---|---|
| no lock | **0.47** | 0.48, 0.53, 0.33, 0.26, 0.17 | 174 s (start frame ~70 s, LTX ~100 s) |
| face lock, FaceFusion's default selector | 0.86 | 0.87, 0.85, 0.80, 0.85, 0.16 | 83 s (start frame reused) |
| **face lock, every frame** (as built) | **0.90** | 0.87, 0.85, 0.81, 0.84, 0.86 | + 17 s for the lock |

LTX keeps the start frame's face for a second, then drifts: after she turns away and back she is a different, younger
woman (0.17). That is why the lock is on by default and matters for video: it brings every frame back to the avatar.
FaceFusion's default (`--face-selector-mode reference`) only swaps faces that look like the first frame's, so the
drifted face was left alone; avatar locks use `one` (the largest face in every frame).

Two problems found on the way, both fixed in the app:
- **macOS ran out of memory (22:49)** when the Qwen start frame and LTX-2.5 stacked in one job: on the older base an
  unloaded MLX model kept its memory (fixed on main, 7acb309). The face lock is now a queue step too, so memory is
  checked before every engine of the pipeline.
- **FaceFusion could not load hyperswap on Core ML for any video** ("loading model hyperswap_1a_256 failed"; images
  were fine). A plain onnxruntime Core ML session of the same file loads, so it is inside FaceFusion's video path. This
  also hits the Face Swap screen's videos. `facefusion.swap` now runs once more on the CPU when a model fails to load:
  97 frames in 12–17 s. A lock that still fails keeps the result as generated (`params.face_lock_note` says why).

## Design as built

### Data (data folder)

`<data>/avatars/<id>/avatar.json` + its reference pictures:

```json
{"id": "4c37bfa122d2", "name": "Mira", "description": "…", "created": 1796416685.0,
 "refs": ["ref-0-07956c.png", "ref-1-….png", "ref-2-….png"], "state": "ready", "job": "<drawing job id>",
 "embedding": [512 floats, the mean ArcFace embedding of the references], "error": null}
```

- Photos given as an avatar must each show exactly one face (FaceFusion's detector, `avatars.one_face`); a group
  photo is refused with "Photo 2 shows 3 people…". `thumb` (`face-*.jpg`) is the face cut out of `refs[0]`: cards and
  the Avatar picker show it, so a photo avatar shows the face it means, not the whole photo. Avatars saved before this
  (2026-12-05) are counted once when listed; a group photo among them gets an `error` asking to replace it.
- `refs[0]` is the anchor for every edit (front, clear face). All refs feed the face lock (FaceFusion averages them)
  and the likeness score. Up to 4. Files get a new random suffix when replaced, so no cache shows an old face.
- `state`: `creating` while its drawing job runs, `ready`, or `error` (the job failed or was cancelled before it drew
  anything; the server settles it when it reads the avatar).
- Deleting an avatar removes its folder; results made with it stay in the Gallery.

### Jobs

| Job | Steps (engines) | Time on the M5 Ultra (base model) |
|---|---|---|
| kind `avatar` (draw from a description) | mlx_image: front portrait from text → three-quarter view and full body edited from it → embeddings | ~2.5 min |
| image + `params.avatar` | mlx_image edit (refs[0] as image 1, prompt = scene) → FaceFusion lock (if installed and `face_lock` ≠ false) → score | ~40 s + ~6 s per image |
| video + `params.avatar` | (no `image`): mlx_image start frame at the video's shape → lock → saved as an upload, `params.image` → ltx_video image to video → FaceFusion on every frame → score (8 sampled frames) | ~3 min for 4 s (start frame ~70 s, LTX ~100 s, lock ~17 s) |

`jobs.Queue._run` hands `avatars.run` a `step(engine, model, params, progress, outputs)`; each step is a normal engine
run (memory wait for that engine's model, its own thread, Cancel, the out-of-memory retry), and `Queue._using`
records the engine in use so nothing treats it as idle. Internal params start with `_` (`_refs`, `_index`); the
server refuses them from clients, so a client can never point the engine at a file. Results: `job.params.identity`,
one score per output (`null` when no face is found).

Memory: never two models at once inside a job. A video job loads Qwen-Image (46 GB peak) for the start frame, then
LTX-2.5 (72 GB); the memory wait before LTX frees the idle image model if the two do not fit. FaceFusion is a
subprocess (~4 GB).

### API (also for the iPhone app, over the LAN when sharing is on)

`GET/POST /api/avatars`, `GET/PATCH/DELETE /api/avatars/{id}`, `POST /api/avatars/{id}/draw`, pictures at
`/avatars/{id}/{file}`; `params.avatar` and `params.face_lock` on image and video jobs. Details in [API.md](API.md).
All allowed over the network (they generate, list and delete like the job routes do), nothing that touches settings.
The iPhone app needs: an avatar picker on its Image and Video screens (`GET /api/avatars`, thumbnails from `urls[0]`),
send `avatar` in params, show `params.identity`. Creating from a description is one POST; the job shows in the
queue like any other. That work belongs to the iPhone repository's session.

### MCP

`list_avatars()`, `create_avatar(name, description | photo_paths)`, and `avatar=` (id or name) on `generate_image`
and `generate_video`; results include `identity`.

### UI

- **Avatars** screen (sidebar, between Face Swap and Gallery): *New avatar* (Describe a person | Use photos), a card
  per avatar with its three pictures, rename in place, *Use in Image*, *Use in Video*, *Edit* (description + Redraw,
  or replace with a photo), *Delete* (asks once), live progress while it is drawn.
- **Image** and **Video**: an *Avatar* row of chips (None + each ready avatar with a round thumbnail) and *Lock the
  face* (when FaceFusion is installed). With an avatar the prompt is labelled *Scene*; the photo-edit and image-to-image
  fields hide on Image; Video says a start frame is drawn first.
- Results carry a badge `Mira · 0.86` (the lowest score of the run); the preview lists *Avatar* and *Likeness*.

## Limits and next steps

- Several people in one scene: the lock swaps the largest face; the prompt says "one person".
- Very small faces (full body far away, night) score lowest; the lock helps a little.
- Expression and age follow the prompt; extreme ones (laughing hard, profile) lower the score but read as the same person.
- If a stricter likeness is ever needed: a per-avatar LoRA (own mflux training adapter, ~1 h per avatar) on top of B.

## Version 2 plan (requested 2026-12-05; not built yet)

The owner's asks: (1) give photos with several people, let the app find the people, ask which one is the avatar, and
cut that one person out (background removed); an avatar is always exactly one person. (2) Put several avatars (up to a
maximum) into one picture or video, including into a photo being edited.

### 1. Avatars from group photos

**What is wrong today (owner, 2026-12-05).** A photo avatar keeps the photo as it is: an avatar made from a group
photo (three people and Santa) shows that whole photo on its card, nobody can tell which face it means, and every
picture made with it starts from the whole group as image 1. An avatar must be one face, shown as a face, and the
owner accepts it before it is saved.

**Flow.** *Use photos* → drop 1–4 photos → the app finds every face and groups the same person across the photos
→ "Which one is the avatar?" shows one round face crop per person (with how many photos they are in) → pick one →
the app **draws the avatar from that person**: a front portrait on plain grey, a three-quarter view and a full body,
the same three pictures a described avatar gets → **preview: Accept · Try again · Choose another person**, with the
likeness of each drawn picture to the person in the photos → only on Accept is the avatar saved and usable.
The card then shows the drawn front portrait, never the source photo. The source photos stay in the avatar's folder
(`sources/`) to measure the likeness against.

**How.**
- `POST /api/avatars/detect {photos: [upload names]}` → `{people: [{id, crop_url, photos: [{photo, box}], count}]}`.
  `engines/face_embed.py` already runs FaceFusion's detector on every face; it gains a `--all` mode that prints
  every face (box, 5 landmarks, embedding) instead of the largest. People = faces grouped by embedding (cosine ≥ 0.5
  joins a group; measured same person 0.66–0.93, different people 0.16–0.22). CPU only, ~0.1 s a face, no GPU lock.
  Face crops are written to a temporary folder in uploads and served like uploads.
- One person in total: skip the question. A photo where the chosen person is missing: left out, said so.
- `POST /api/avatars {name, photos, person: <id from detect>}` creates the avatar as a **draft** (`state: "draft"`,
  hidden from the Avatar picker) and queues the job that draws it. `POST /api/avatars/{id}/accept` makes it
  `ready`; `POST /api/avatars/{id}/draw` is Try again (new seed); deleting a draft is Choose another person. Drawing:
  for each photo,
  crop around the person (face box widened to head and shoulders, or the whole body when the photo shows it), then
  remove the background with the Remove background engine (BiRefNet, already on main) onto plain light grey, the
  same background the drawn avatars have. This is a job (kind `avatar`, steps: birefnet per photo → embeddings),
  so it shows progress and goes through the memory check like the others.
- **Overlapping people.** BiRefNet keeps everything that stands out, so a neighbour touching the person can stay in
  the cut-out. Check: after the cut-out, detect faces again; more than one face → fall back to Qwen-Image 2.1 edit
  "the person from image 1 alone, head and shoulders, plain light grey background" on the crop, then check the
  likeness of the result against the chosen person (keep it only at ≥ 0.75, else ask for another photo).
- **Remove background as its own feature** is already on main (*Remove background* on a result, BiRefNet). Version 2
  only reuses it; a *Remove background* button on any uploaded photo (not only results) is a small separate follow-up.
- Drawing from the cut-out: Qwen-Image 2.1 edit with the best cut-out (largest, sharpest, most frontal face) as
  image 1: "Studio headshot photo of the person from image 1, facing the camera, plain light grey background …",
  then the two views from that portrait (the same prompts as drawn avatars, `avatars.FRONT`/`VIEWS`). Each drawn
  picture is scored against the person's faces in the photos; below 0.6 the preview says the likeness is weak.
- Quick fix, **built 2026-12-05**: refuse to make a photo avatar from a picture with more than one face
  ("This photo shows 3 people. Use a photo of one person, or wait for the people picker"), and show a face crop
  (not the whole photo) on photo avatars' cards. Existing photo avatars like "Test" keep working; redo them once the
  picker is in.
- Rule kept: an avatar is one person. A drawn avatar is already one; a photo avatar now is too.

### 2. Several avatars in one picture or video

**Maximum: 3 per picture or video** (2 recommended, shown as a hint). Qwen-Image 2.1 edit takes up to 10 references,
but each extra person makes faces mix and the image slower; 3 is the most worth testing, and the measurement below
decides whether 3 stays.

**How.**
- API: `params.avatars: [id, …]` (1–3; the server refuses more), with `params.avatar` still accepted as one, so the
  iPhone app and the MCP keep working. `params.identity` becomes one score per avatar per output:
  `[{"<avatar id>": 0.86, "<other>": 0.81}, …]`.
- Prompt: each avatar's front portrait is one reference image, in order; the prompt names them by number and name:
  "Image 1 is Mira, image 2 is Tomas. A photo of Mira and Tomas, {scene}. Keep each face, identity and hair exactly as
  in their image. Exactly 2 people." The UI writes names in the scene as the user types them ("Mira hands Tomas a
  coffee"), so the user writes the scene with names.
- **Face lock with several people.** After generating, detect every face in the result, match faces to avatars by
  likeness (best overall pairing), then lock each face with its own avatar: FaceFusion run once per avatar with
  `--face-selector-mode reference` and the reference face set to that face. Video: the same on the start frame,
  then per frame the reference mode follows each face; frames where a face drifted too far are matched again
  (this is where the every-frame mode we use today does not work: it would put one face on everybody).
- **Photo edit with avatars.** *Start from a photo* plus avatars: the photo is image 1, the avatars images 2…; the
  prompt is the instruction ("put Mira next to the man on the bench"). Today choosing an avatar hides the photo field;
  in version 2 both can be used together.
- UI: the Avatar row becomes multi-select (chips with a check mark, at most 3, the 4th greys out with "3 at most");
  the badge shows each name with its score ("Mira 0.86 · Tomas 0.81").

**Measure before building the UI** (like version 1): 2 and 3 avatars × 10 scenes, Qwen-Image 2.1 Turbo, scored per
avatar after pairing faces, checked by eye for mixed faces, swapped identities and extra copies. Pass: every avatar
≥ 0.7 on average, no image with the wrong face on a person. If 3 fails, the maximum is 2. One video with 2 avatars
through the face lock.

### Time and order

0. Quick fix: refuse multi-face photos, face crop on cards: about an hour.
1. Multi-face detection, grouping and the "which one" question, the BiRefNet cut-out, drawing the avatar from it
   and the Accept / Try again preview: about a day.
2. The 2–3 avatar measurement (about an hour of GPU), then the multi-avatar pipeline, per-face lock and UI: about a day.
3. Photo edit with avatars: a few hours (prompt and field changes on top of 2).
4. iPhone: the multi-select picker and the person question, through the iPhone session (API only).

[URGENT] for when it is built: avatars made from photos will look different (a drawn portrait on grey instead of the
original photo, accepted by you first), a photo with several people asks which one, and the Avatar row on Image and
Video becomes multi-select.
