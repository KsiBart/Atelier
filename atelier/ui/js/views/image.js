import { state } from "../store.js";
import { dropZone, h, slider } from "../ui.js";
import { aspectOf, avatarPicker, fit, generate, goLabel, modelPicker, plainPrompt, promptChips, recentPanel, restore, studio, teamNames, withPeople, withStyle } from "./studio.js";
import { teamOf } from "../store.js";
import { enhancer } from "./enhance.js";

const SIZES = { "1:1": [1024, 1024], "4:3": [1184, 880], "3:4": [880, 1184], "16:9": [1360, 768], "9:16": [768, 1360], "2K": [2048, 2048] };

// Kept across tab switches so the prompt is never lost.
const form = { model: null, prompt: "", negative_prompt: "", ratio: "1:1", width: 1024, height: 1024, steps: 40, guidance: 1, seed: "", count: 1, image: null, aspect: null, strength: 0.6, edit_image: null, avatars: [], face_lock: true, vary_expression: true, vary_hair: false, style: "" };
// "Original": the start image's shape at the model's default ~1 MP, on Qwen-Image's grid (engines.GRID)
const PIXELS = 1024 * 1024, GRID = [16, 256, 2048];
const original = () => { form.ratio = "Original"; [form.width, form.height] = fit(form.aspect, PIXELS, GRID); };
const COUNTS = [1, 2, 4, 8]; // images per run (8 at most, as before)
let advanced = false; // the Advanced section stays open across rebuilds (a start image is chosen inside it)

// After a reuse: measure the start image, so Original can be offered for it.
const measure = (build) => {
  if (form.ratio !== "Original") form.aspect = null;
  const img = form.image;
  if (img && !form.aspect) aspectOf(img).then((a) => { if (form.image === img) { form.aspect = a; build(); } }, () => {});
};

export function imageView() {
  const go = h("button", { class: "btn primary make" });
  const controls = h("div", { class: "controls" });
  const reuse = (job) => { restore(form, { edit_image: null, style: "", ...job.params, prompt: plainPrompt(job.params), ...(job.params.extend && { image: null }), avatars: teamOf(job.params), model: job.model }, SIZES); measure(build); build(); };
  const recent = recentPanel("image", form, SIZES, { reuse, rebuild: () => build(),
    settings: () => ({ width: form.width, height: form.height, count: form.count, steps: form.steps, guidance: form.guidance, style: form.style || null }) });
  const ready = () => state.models.some((m) => m.kind === "image" && m.status.state === "installed");
  const enh = enhancer("image", { get: () => form.prompt, model: () => form.model, hidden: () => !!form.edit_image || !ready(),
    set: (text) => { form.prompt = text; build(); controls.querySelector("textarea")?.focus(); } });
  const build = () => {
    const picker = modelPicker("image", Object.assign(form, { onModel: build }));
    const m = state.models.find((x) => x.id === form.model);
    // avatars: the prompt is the scene (or, with a photo, what to do in it); the people come from the avatars
    const av = form.avatars?.length ? teamNames(form.avatars) : "";
    const edit = !!form.edit_image; // with a photo the prompt is an instruction and the job edits that photo
    goLabel(go, edit ? "Edit photo" : "Generate");
    go.disabled = !ready(); // the card above says why: the job would only fail with "unknown model None"
    if (ready()) go.removeAttribute("title"); else go.title = "Install an image model first";
    const many = form.avatars?.length > 1;
    const prompt = h("textarea", { autofocus: true, placeholder: edit && av ? `Put ${av} into the photo: "${many ? "they sit on the bench, talking" : "sitting on the bench, reading"}"…`
      : edit ? "Change her jacket to a red raincoat…" : many ? `${av} play chess in a café, autumn light…` : av ? "On a beach at sunset, white linen shirt, waist-up…" : "A cinematic portrait of…" }, form.prompt);
    prompt.oninput = () => (form.prompt = prompt.value);
    prompt.onkeydown = (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) go.click(); }; // a handler that returns false cancels the key
    const neg = h("input", { type: "text", placeholder: "Things to avoid (optional)", value: form.negative_prompt });
    neg.oninput = () => (form.negative_prompt = neg.value);
    const seed = h("input", { type: "number", placeholder: "Random", value: form.seed });
    seed.oninput = () => (form.seed = seed.value);
    const ratios = [form.image && form.aspect && "Original", ...Object.keys(SIZES)].filter(Boolean).map((r) =>
      h("button", { class: `chip${r === form.ratio ? " on" : ""}`, "data-k": `r${r}`, title: r === "Original" ? "The start image's own shape" : null,
        onclick: () => { if (r === "Original") original(); else { form.ratio = r; [form.width, form.height] = SIZES[r]; } build(); } }, r));
    // a new start image switches to its own shape (no squashing); removing it brings back 1:1 if Original was on
    const pickImage = async (n) => {
      form.image = n;
      if (!n && form.ratio === "Original") { form.ratio = "1:1"; [form.width, form.height] = SIZES["1:1"]; }
      if (n) try { form.aspect = await aspectOf(n); original(); } catch { form.aspect = null; }
      if (form.image === n) build();
    };
    const photo = dropZone({ label: "Your photo", hint: "drop one to edit it, or click to choose", value: form.edit_image, onChange: (n) => { form.edit_image = n; build(); } });
    photo.classList.add("drop-line");
    const counts = [...new Set([...COUNTS, form.count])].sort((a, b) => a - b).map((n) =>
      h("button", { type: "button", class: `chip sm${n === form.count ? " on" : ""}`, "data-k": `n${n}`, "aria-pressed": String(n === form.count), onclick: () => { form.count = n; build(); } }, n));
    const refocus = controls.contains(document.activeElement) && document.activeElement.dataset.k; // a chip keeps keyboard focus across the rebuild
    controls.replaceChildren(...[
      h("h1", {}, "Image"),
      h("p", { class: "sub" }, edit && av ? `Puts ${av} into your photo; the place and anyone in it stay.` : edit ? "Edits your photo: the person, pose and background stay as they are."
        : av ? `${av} in any scene: describe where, what they wear and do.` : m ? m.description : "Text to image"),
      picker,
      avatarPicker(form, build),
      h("div", { class: "field" }, h("div", { class: "label-row" }, h("label", {}, edit ? "What to change" : av ? "Scene" : "Prompt"), enh.button), withPeople(form, prompt),
        !edit && promptChips("image", form, SIZES, build, { tries: !av })),
      h("div", { class: "field" }, h("label", {}, av ? "Into a photo (optional)" : "Start from a photo (optional)"), photo),
      !edit && h("div", { class: "field" }, h("label", {}, "Shape", h("output", {}, `${form.width}×${form.height}`)), h("div", { class: "chips" }, ratios)),
      // one row: how many images, and the Advanced toggle (Generate stays on screen at 1280×800)
      h("div", { class: "count-row" }, h("span", { class: "count-label", id: "img-count" }, "Images"),
        h("div", { class: "chips", role: "group", "aria-labelledby": "img-count" }, counts),
        h("button", { type: "button", class: "adv-toggle", "data-k": "adv", "aria-expanded": String(advanced), "aria-controls": "img-advanced", onclick: () => { advanced = !advanced; build(); } }, "Advanced")),
      advanced && h("div", { class: "advanced", id: "img-advanced" },
        h("div", { class: "field" }, h("label", {}, "Negative prompt"), neg),
        slider("Steps", form, "steps", { min: 4, max: 80 }),
        slider("Guidance", form, "guidance", { min: 1, max: 8, step: 0.5, fmt: (v) => (v === 1 ? "off" : v) }),
        h("div", { class: "field" }, h("label", {}, "Seed"), seed),
        !edit && !av && h("div", { class: "field" }, h("label", {}, "Start from image"),
          dropZone({ label: "Image to image", value: form.image, onChange: pickImage, examples: "start" })),
        !edit && !av && slider("Change amount", form, "strength", { min: 0.1, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` })),
      h("div", { class: "go-row" }, go),
      recent,
    ].filter(Boolean));
    if (refocus) controls.querySelector(`[data-k="${refocus}"]`)?.focus();
    enh.refresh();
  };
  go.onclick = () => {
    const { negative_prompt, width, height, steps, guidance, seed, count, strength, edit_image } = form;
    const style = !edit_image && form.style ? form.style : null; // an edit is an instruction: no style suffix
    const prompt = style ? withStyle(form.prompt, style) : form.prompt;
    const avatars = form.avatars?.length ? form.avatars : null;
    const image = edit_image || avatars ? null : form.image; // an edit starts from the photo alone
    const shape = image && form.ratio === "Original" ? "original" : null; // the server sizes it from the image
    generate("image", form, { prompt, style, negative_prompt, width, height, shape, steps, guidance, seed: seed === "" ? null : Number(seed), count, image, strength: image ? strength : null, edit_image, avatars, face_lock: avatars ? form.face_lock : null, ...(avatars?.length === 1 && { vary_expression: form.vary_expression !== false, vary_hair: !!form.vary_hair }) }, go);
  };
  build();
  return studio("image", controls, {
    onReuse: reuse,
    cleanup: () => { recent.cleanup(); enh.cleanup(); },
    overlay: enh.card,
    onInput: (p) => { // Refine in Image (image to image again) or Edit in Image (the result as the photo to edit)
      if (p.image) advanced = true; // Refine: the start image sits under Advanced, so show it
      restore(form, { edit_image: null, avatars: [], ...p }, SIZES); measure(build); build();
      if (p.edit_image) setTimeout(() => controls.querySelector("textarea")?.focus()); // once on screen: type what to change
    },
  });
}

// Avatars → "Use in Image": a new picture of that person
export function useAvatarInImage(id) {
  Object.assign(form, { avatars: [id], edit_image: null, image: null, prompt: "" });
  if (form.ratio === "Original") { form.ratio = "3:4"; [form.width, form.height] = SIZES["3:4"]; }
  location.hash = "image";
}
