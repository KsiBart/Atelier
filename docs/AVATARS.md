# Avatars

A reusable person: made once (drawn from a description, or from your own photos of a fictional or consenting person),
then put into any image or video with the same face. This file is the research behind it, the measurements, and the
design as built (`atelier/avatars.py`).

## The answer in one paragraph

**Qwen-Image 2.1's own edit pipeline with ONE reference picture** (the avatar's front portrait as "image 1", the
user's prompt as the scene) keeps the person: mean face match **0.84** over 20 varied scenes, every one above 0.66,
against **0.45** for a detailed description alone. It needs no training and no extra model, and costs ~1 s more per
image than text to image. Three reference pictures score the same but make Qwen draw **two or three copies of the person**
in most scenes, so each picture is drawn from one reference (taken in turn, see Variety below). **FaceFusion** afterwards (the "face lock") barely moves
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
  97 frames in 12–17 s. A lock that still fails keeps the result as generated (`params.face_lock_notes` says why, per output; `face_lock_note` is the first), also when FaceFusion writes nothing without an error. Image and Video show it under that picture or clip (*Face not locked on this picture*, with Try again and Show log) and mark its strip tile amber.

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
- Each picture is drawn from one of the `portraits` (the refs whose face is at least 15 % of the picture's height, so
  not a full-body shot; `refs[0]` always), taken in turn by seed. All refs feed the face lock (FaceFusion averages them)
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

## Variety (2026-12-05): another photo, expression and angle per picture

Before, every picture came from `refs[0]` with "keep the face exactly as in image 1": Qwen copied the reference's
expression and head angle into every scene, and photos 2–4 changed nothing but the face lock. Now an image job with
an avatar runs one step per picture (the model stays loaded): picture *i* uses seed + *i*, the portrait
`portraits[(seed + i) % n]`, and a prompt that keeps the identity (face shape, features, skin, hair) but frees
expression, head angle, pose, clothes and background. Where the scene names no expression or angle, `vary()` adds a
random one (seeded, so a seed reproduces its picture). Group prompts free expressions and angles the same way.

Measured (Turbo, Kofi from photos: front + three-quarter portraits, the full body left out; 8 scenes, same seeds,
contact sheet `build/avatars/variety.jpg`): likeness 0.91 → **0.82** mean (min 0.70, all clearly the same person;
ArcFace marks smiles and turned heads down, and the face lock still lifts any face below 0.75), and the faces' mutual
similarity 0.95 → **0.81**: the old row is one frontal stare eight times, the new one laughs, smiles and turns.

### Stronger variety (2026-12-05, measured on two real people)

The first word lists (four kinds of smile, "head turned slightly") came out as each photo's own expression: one person
smiled in 7 of 8 pictures, the other laughed or smiled exactly as in whichever photo was drawn from. Now `vary()` picks
from eight distinct expressions (serious, laughing, surprised, looking down, neutral, mid-sentence, eyes closed, slight
frown) and strong angles (profile, turned away, over the shoulder, looking up and away), written as "Expression: … Pose:
…", and the prompt says they are new, not image 1's. Same seeds, Turbo, 8 scenes each (expressions from FaceFusion's
68 landmarks: mouth gap and corners):

| | Person 1: expressions | likeness | Person 2: expressions | likeness |
|---|---|---|---|---|
| Before | 7 smiles, 1 neutral | 0.81 | 4 smiles, 3 laughs, 1 neutral | 0.81 |
| **Now** | 6 neutral/serious/surprised, 1 laugh, 1 smile | 0.69 | 5 neutral/serious, 3 laughs | 0.73 |

ArcFace marks changed expressions and turned heads down (lowest 0.47–0.56: profile and over the shoulder); on the
contact sheet both still read as themselves, and the face lock lifts any face below 0.75. A prompt that names an
expression or angle ("smiling at the camera") gets exactly that, with no random one added.

### Vary expression and Vary hairstyle switches (2026-12-05)

Tested by the owner: pictures still had one expression. The prompt helper's rewrite said "calm expression, looking
toward the camera", so `vary()` saw an expression and an angle named and added nothing. Two switches now sit under the
avatar picker on Image and Video (one avatar, no photo to edit; on/off switches with their effect under the name
since R2 A4). The picker also shows avatars still being drawn ("Drawing", a turning ring) or waiting for a check
("Check", an amber dot), dimmed: a click explains why they can't be picked yet, with *Open Avatars ›*, and they become
pickable in place when ready:

- **Vary expression** (on by default; `params.vary_expression: true`): the first picture keeps what the prompt names;
  every later one drops the prompt's comma phrases that name an expression or angle (never the first phrase, the scene
  itself) and gets its own. Off (`false`): nothing added. Absent (old jobs, the API): as before, only where the prompt
  names none.
- **Vary hairstyle** (off by default; `params.vary_hair: true`): "Hairstyle: …, same hair colour" (high ponytail, bun,
  braid, slicked back, loose and windswept, half up), and the identity line keeps the hair colour instead of the hair.
- The lists are shuffled once per job (by its seed), so a job's pictures never repeat a look while the list lasts; the
  plain default look ("calm, neutral face", "looking straight at the camera") is no longer in them.

Measured (Turbo, Mira, fictional; the helper's prompt "on a beach at sunset, white linen shirt, waist-up, calm
expression, looking toward the camera", 4 pictures, seed 900, lock off; `build/avatars/vary-switches.jpg`):

| | Pictures 2–4 | Likeness |
|---|---|---|
| Before | the same calm frontal face four times | 0.92–0.94 |
| First try: the expression added "instead of the expression described above", independent random picks | 1 of 3 changed (eyes closed); picks repeated the prompt's look | 0.86–0.94 |
| **Vary expression** (phrases dropped, shuffled lists) | laughing in profile, surprised looking up, serious turned away | 0.76–0.94 |
| **+ Vary hairstyle** | braid and bun clearly; slicked back and windswept barely | 0.76–0.93 |

## Avatars from real photos (2026-12-05): the person's own head, not a redrawn portrait

Measured on two real photos of one consenting person (a close-up in a big straw hat, and a half-body shot with a
Christmas sweater by a window); 8 scenes, same seeds, Turbo unless noted, scored against the face in the photos:

| References drawn from | Likeness in scenes | What leaked |
|---|---|---|
| The photos as they are (an avatar made straight from photos) | 0.87 mean | the hat (2 of 8), the sweater, the window and tree |
| The draft as built in v2: cut out, then redrawn as a studio portrait, side view and full body (base model, lock on) | 0.60 mean (0.56–0.66); the redrawn pictures themselves only 0.67–0.72 | nothing |
| Same, face lock aimed at the real photos instead | 0.65 (the lock lowered both: 0.66 → 0.63 / 0.65) | nothing |
| The head cut from each photo (2.2 face heights square) | 0.88 | the hat (3 of 8), window, sweater |
| That with the background removed onto grey | 0.87 | the hat (3 of 8) |
| That, plus "no hat or other headwear unless the description names one" | 0.84 (one 0.60) | nothing on Turbo; the sweater in 3 of 8 on base |
| **Hair to neck only (2 face heights, centred higher), plus "unless the description names clothing, plain everyday clothes, not those in image 1"** | **0.85** (min 0.79) | nothing |

End to end through the app (base model, 40 steps, face lock on, the 2.2-face-height crop): the draft's cut-outs score
0.92 against the photos, scenes 0.84 mean (0.70–0.88) where the redrawn draft gave 0.60.

So a draft made from photos is now the person's head and hair cut out of each photo they are in (largest first, up
to 4, hair to neck, BiRefNet onto grey, `_heads`), and nothing is redrawn: the draft shows those cut-outs with their likeness, and
Try again is gone (cutting out gives the same result each time; Choose another person and Delete remain). Scene and
group prompts say no headwear unless the description names it. Limits: a neighbour's head close to the person can
stay in the cut-out; clothing colours from the crop sometimes show in a sleeve.

## Version 2 (built 2026-12-05): group photos, several avatars, avatars in a photo

The owner's asks: give photos with several people and say which one is the avatar, see the avatar drawn from that
person and accept it first; put up to a maximum of avatars into one picture, video or photo edit.

### Avatars from photos with several people

*Use photos* → 1–4 photos → `POST /api/avatars/detect` finds every face (`face_embed.py --all`, CPU, ~2 s) and groups
the same person across the photos (likeness ≥ 0.5; faces under 40 px are skipped) → "Which one is the avatar?" with
one round face per person (one person: picked for you) → *Draw this person* creates a **draft** avatar
(`source: "photos"`, the photos kept in its `sources/`, its identity = the mean of that person's faces in the photos)
and an `avatar` job: the person's best photo is cropped to head and shoulders, the background removed with BiRefNet
onto plain grey (`cutout.png`; without BiRefNet the crop is used), the portrait drawn from that cut-out
(`PHOTO_FRONT`), then the side view and full body as for described avatars → the card shows the three drawn pictures
with each one's likeness to the person in the photos and **Accept · Try again · Choose another person**. Only an
accepted avatar can be used. Measured (fictional trio photo, base model): 118 s; drawn pictures 0.94, 0.79, 0.86.

The older `{name, photos}` call (photos used as they are, one face each) stays for the iPhone app.

### Several avatars in one picture (measured: Turbo, 10 scenes each, 3 fictional people)

| | Mean | Worst | Copies of a person | Missing person | Time |
|---|---|---|---|---|---|
| 2 avatars | 0.86 | 0.69 | none | none | 8.6 s |
| 3 avatars | 0.86 | 0.70 | none | none | 9.2 s |
| 2 avatars put into a photo (empty scene) | 0.66 | 0.42 | none | none | ~10 s |
| the same, face lock on every face | 0.85 / 0.84 / 0.73 | 0.72 / 0.68 / 0.57 | | | +11 s (2), +17 s (3) |

- Each avatar's front portrait is one reference image, in the order picked; the prompt names them
  ("Image 1 is Mira, image 2 is Tomas. A photo of Mira and Tomas, … Exactly 2 people.", `avatars.group_prompt`).
  Unlike three views of one person (copies, version 1), one portrait per person gives no copies.
- **Maximum 3** (`avatars.MAX_TEAM`): 3 scored like 2. The UI says "2 work best" because faces are smaller with 3.
- **Face lock only where it helps.** The swap made good faces slightly less alike (0.86 → 0.85) and lifted weak, small
  ones (0.66 → 0.73), so on pictures a face is locked only when it is below 0.75 like its avatar (`LOCK_BELOW`). Faces
  are paired with avatars by likeness (best total, `avatars.pair`) and locked one avatar at a time on its own face
  (FaceFusion `--face-selector-mode reference` at that face's place). Videos are always locked.
- **Clothes.** Everyone wears the reference's black t-shirt unless the scene names clothes; head-only references did
  not change that. Named outfits are followed ("Mira in a red coat, Kofi in a green sweater").
- **Photo edit with avatars:** the photo is image 1, the avatars images 2…; the output keeps the photo's shape at
  ~1 MP. Avatars added to a wide scene are small and far away, which keeps their likeness lower (0.56–0.85).

End-to-end through the app (base model): Mira and Kofi playing chess in a park, outfits named: 0.87 and 0.87 (42 s);
Mira and Kofi put into a photo of an empty park bench: 0.59 and 0.56 (54 s; small faces); a 4 s video of both on a beach
(start frame drawn, ~4 min).

### Several avatars in a video

Each avatar's lock is a FaceFusion pass on the face paired with it in the first frame. LTX-2.5 lets faces drift
(Mira: 0.91 like her first-frame face at the start, 0.25 a second later), and at FaceFusion's default reference
distance (0.3) the drifted frames were not swapped (Mira 0.30–0.37). At 0.45 her lock holds through the clip
(0.73–0.81) without touching the other person; at 0.6 one person's pass changed the other person too. Built at 0.45.
Kofi stayed at 0.4–0.5 whatever the setting (weight 0.8, face enhancer): his face is dark against a sunset, which the
face recogniser reads poorly. By eye he is Kofi. Light faces from the front for the best likeness.
(`build/avatars/e2e-v2-video-locked.mp4`, `e2e-v2.jpg`, `multi-*.jpg`.)

### API, MCP, UI

- API: `POST /api/avatars/detect`, `POST /api/avatars` with `{name, detection, person}`, `POST /api/avatars/{id}/accept`;
  jobs take `params.avatars` (1–3) and, for images, `edit_image` together with them; `params.identity` is
  `{avatar id: likeness}` per output with several. See API.md.
- MCP: `avatars=[…]` on `generate_image` / `generate_video`; `create_avatar(photo_paths=…)` returns the people when
  there are several (call again with `person`), then a draft; `accept_avatar(id)`.
- UI: Avatars screen as above; on Image and Video the Avatars row picks up to 3 (names go in the prompt), *Lock the
  faces*; Image's *Into a photo* puts the chosen avatars into a dropped photo; badges "Mira 0.86 · Kofi 0.81".
- iPhone: still the older photo path; the people picker, drafts and several avatars need the iPhone session.
