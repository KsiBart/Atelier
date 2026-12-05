import { state } from "../store.js";
import { dropZone, h, slider } from "../ui.js";
import { aspectOf, avatarPicker, fit, generate, modelPicker, promptExamples, restore, studio } from "./studio.js";
import { avatarOf } from "../store.js";

const SIZES = { "1:1": [1024, 1024], "4:3": [1184, 880], "3:4": [880, 1184], "16:9": [1360, 768], "9:16": [768, 1360], "2K": [2048, 2048] };

// Kept across tab switches so the prompt is never lost.
const form = { model: null, prompt: "", negative_prompt: "", ratio: "1:1", width: 1024, height: 1024, steps: 40, guidance: 1, seed: "", count: 1, image: null, aspect: null, strength: 0.6, edit_image: null, avatar: null, face_lock: true };
// "Original": the start image's shape at the model's default ~1 MP, on Qwen-Image's grid (engines.GRID)
const PIXELS = 1024 * 1024, GRID = [16, 256, 2048];
const original = () => { form.ratio = "Original"; [form.width, form.height] = fit(form.aspect, PIXELS, GRID); };
let advanced = false; // the Advanced section stays open across rebuilds (a start image is chosen inside it)

// After a reuse: measure the start image, so Original can be offered for it.
const measure = (build) => {
  if (form.ratio !== "Original") form.aspect = null;
  const img = form.image;
  if (img && !form.aspect) aspectOf(img).then((a) => { if (form.image === img) { form.aspect = a; build(); } }, () => {});
};

export function imageView() {
  const go = h("button", { class: "btn primary" }, "Generate");
  const controls = h("div", { class: "controls" });
  const build = () => {
    const picker = modelPicker("image", Object.assign(form, { onModel: build }));
    const m = state.models.find((x) => x.id === form.model);
    const av = avatarOf(form.avatar); // an avatar: the prompt is the scene, the person comes from the avatar
    if (av) form.edit_image = null;
    const edit = !!form.edit_image; // with a photo the prompt is an instruction and the job edits that photo
    go.textContent = edit ? "Edit photo" : "Generate";
    const prompt = h("textarea", { placeholder: edit ? "Change her jacket to a red raincoat…" : av ? "On a beach at sunset, white linen shirt, waist-up…" : "A cinematic portrait of…", autofocus: true }, form.prompt);
    prompt.oninput = () => (form.prompt = prompt.value);
    prompt.onkeydown = (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) go.click(); }; // a handler that returns false cancels the key
    const neg = h("input", { type: "text", placeholder: "Things to avoid (optional)", value: form.negative_prompt });
    neg.oninput = () => (form.negative_prompt = neg.value);
    const seed = h("input", { type: "number", placeholder: "Random", value: form.seed });
    seed.oninput = () => (form.seed = seed.value);
    const ratios = [form.image && form.aspect && "Original", ...Object.keys(SIZES)].filter(Boolean).map((r) =>
      h("button", { class: `chip${r === form.ratio ? " on" : ""}`, title: r === "Original" ? "The start image's own shape" : null,
        onclick: () => { if (r === "Original") original(); else { form.ratio = r; [form.width, form.height] = SIZES[r]; } build(); } }, r));
    // a new start image switches to its own shape (no squashing); removing it brings back 1:1 if Original was on
    const pickImage = async (n) => {
      form.image = n;
      if (!n && form.ratio === "Original") { form.ratio = "1:1"; [form.width, form.height] = SIZES["1:1"]; }
      if (n) try { form.aspect = await aspectOf(n); original(); } catch { form.aspect = null; }
      if (form.image === n) build();
    };
    controls.replaceChildren(...[
      h("h1", {}, "Image"),
      h("p", { class: "sub" }, edit ? "Edits your photo: the person, pose and background stay as they are." : av ? `${av.name} in any scene: describe where, what they wear and do.` : m ? m.description : "Text to image"),
      picker,
      !edit && avatarPicker(form, build),
      h("div", { class: "field" }, h("label", {}, edit ? "What to change" : av ? "Scene" : "Prompt", !edit && !av && promptExamples("image", form, SIZES, build), h("output", {}, "⌘↩ to generate")), prompt),
      !av && h("div", { class: "field" }, h("label", {}, "Start from a photo (optional)"),
        dropZone({ label: "Your photo", hint: "Drop a photo to edit it, or click to choose", value: form.edit_image, onChange: (n) => { form.edit_image = n; build(); } })),
      !edit && h("div", { class: "field" }, h("label", {}, "Shape", h("output", {}, `${form.width}×${form.height}`)), h("div", { class: "chips" }, ratios)),
      slider("Images", form, "count", { min: 1, max: 8 }),
      h("details", { open: advanced, ontoggle: (e) => (advanced = e.target.open) }, h("summary", {}, "Advanced"), h("div", {},
        h("div", { class: "field" }, h("label", {}, "Negative prompt"), neg),
        slider("Steps", form, "steps", { min: 4, max: 80 }),
        slider("Guidance", form, "guidance", { min: 1, max: 8, step: 0.5, fmt: (v) => (v === 1 ? "off" : v) }),
        h("div", { class: "field" }, h("label", {}, "Seed"), seed),
        !edit && !av && h("div", { class: "field" }, h("label", {}, "Start from image"),
          dropZone({ label: "Image to image", value: form.image, onChange: pickImage, examples: "start" })),
        !edit && !av && slider("Change amount", form, "strength", { min: 0.1, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` }))),
      h("div", { class: "sticky-go" }, go),
    ].filter(Boolean));
  };
  go.onclick = () => {
    const { prompt, negative_prompt, width, height, steps, guidance, seed, count, strength, edit_image } = form;
    const avatar = edit_image ? null : form.avatar;
    const image = edit_image || avatar ? null : form.image; // an edit starts from the photo alone
    const shape = image && form.ratio === "Original" ? "original" : null; // the server sizes it from the image
    generate("image", form, { prompt, negative_prompt, width, height, shape, steps, guidance, seed: seed === "" ? null : Number(seed), count, image, strength: image ? strength : null, edit_image, avatar, face_lock: avatar ? form.face_lock : null }, go);
  };
  build();
  return studio("image", controls, {
    onReuse: (job) => { restore(form, { edit_image: null, avatar: null, ...job.params, ...(job.params.extend && { image: null }), model: job.model }, SIZES); measure(build); build(); },
    onInput: (p) => { // Refine in Image (image to image again) or Edit in Image (the result as the photo to edit)
      restore(form, { edit_image: null, avatar: null, ...p }, SIZES); measure(build); build();
      if (p.edit_image) setTimeout(() => controls.querySelector("textarea")?.focus()); // once on screen: type what to change
    },
  });
}

// Avatars → "Use in Image": a new picture of that person
export function useAvatarInImage(id) {
  Object.assign(form, { avatar: id, edit_image: null, image: null, prompt: "" });
  if (form.ratio === "Original") { form.ratio = "3:4"; [form.width, form.height] = SIZES["3:4"]; }
  location.hash = "image";
}
