import { dropZone, h, slider } from "../ui.js";
import { aspectOf, avatarPicker, fit, generate, goLabel, modelPicker, promptChips, recentPanel, restore, studio, teamNames, withPeople } from "./studio.js";
import { teamOf } from "../store.js";

const SIZES = { "16:9": [1280, 704], "9:16": [704, 1280], "1:1": [960, 960], "3:2": [768, 512] };
const form = { model: null, prompt: "", negative_prompt: "", ratio: "16:9", width: 1280, height: 704, seconds: 5, fps: 24, seed: "", image: null, aspect: null, fast: false, avatars: [], face_lock: true };
// "Original": the start image's shape at the pixel count of the model's default size, on LTX's grid (engines.GRID)
const PIXELS = 1280 * 704, GRID = [64, 256, 1920];
const original = () => { form.ratio = "Original"; [form.width, form.height] = fit(form.aspect, PIXELS, GRID); };

export function videoView() {
  const go = h("button", { class: "btn primary make" });
  goLabel(go, "Generate video");
  const controls = h("div", { class: "controls" });
  const reuse = (job) => {
    restore(form, { ...job.params, avatars: teamOf(job.params), model: job.model, seconds: Math.round((job.params.frames - 1) / job.params.fps) }, SIZES);
    if (form.ratio !== "Original") form.aspect = null; // another image: measure it, so Original can be offered
    const img = form.image;
    if (img && !form.aspect) aspectOf(img).then((a) => { if (form.image === img) { form.aspect = a; build(); } }, () => {});
    build();
  };
  const recent = recentPanel("video", form, SIZES, { reuse, rebuild: () => build(),
    settings: () => ({ width: form.width, height: form.height, seconds: form.seconds, fps: form.fps, fast: form.fast }) });
  const build = () => {
    const av = form.avatars?.length ? teamNames(form.avatars) : "";
    const prompt = h("textarea", { placeholder: av ? `Where ${av} ${form.avatars.length > 1 ? "are" : "is"} and what happens: "${form.avatars.length > 1 ? "they walk along the shore at sunset, talking" : "walks along the shore at sunset, waves, wind"}"…` : "Describe the scene, the motion and the camera. Mention sounds and speech too." }, form.prompt);
    prompt.oninput = () => (form.prompt = prompt.value);
    prompt.onkeydown = (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) go.click(); }; // a handler that returns false cancels the key
    const neg = h("input", { type: "text", placeholder: "Things to avoid (optional)", value: form.negative_prompt });
    neg.oninput = () => (form.negative_prompt = neg.value);
    const seed = h("input", { type: "number", placeholder: "Random", value: form.seed });
    seed.oninput = () => (form.seed = seed.value);
    const ratios = [form.image && form.aspect && "Original", ...Object.keys(SIZES)].filter(Boolean).map((r) =>
      h("button", { class: `chip${r === form.ratio ? " on" : ""}`, title: r === "Original" ? "The start image's own shape" : null,
        onclick: () => { if (r === "Original") original(); else { form.ratio = r; [form.width, form.height] = SIZES[r]; } build(); } }, r));
    // a new start image switches to its own shape; removing it brings back 16:9 if Original was on
    const pickImage = async (n) => {
      form.image = n;
      if (!n && form.ratio === "Original") { form.ratio = "16:9"; [form.width, form.height] = SIZES["16:9"]; }
      if (n) try { form.aspect = await aspectOf(n); original(); } catch { form.aspect = null; } // unreadable here: keep the shape
      if (form.image === n) build();
    };
    controls.replaceChildren(...[
      h("h1", {}, "Video"),
      h("p", { class: "sub" }, av && !form.image ? `${av} in a short clip with sound. A start frame of them in the scene is drawn first (about a minute).` : "Realistic short clips with sound, from text or a start image."),
      modelPicker("video", Object.assign(form, { onModel: build })),
      avatarPicker(form, build),
      h("div", { class: "field" }, h("label", {}, "Prompt"), withPeople(form, prompt), promptChips("video", form, SIZES, build, { style: false })),
      h("div", { class: "field" }, h("label", {}, "Start image (optional)"),
        dropZone({ label: "Animate an image", value: form.image, onChange: pickImage, examples: "start" })),
      h("div", { class: "field" }, h("label", {}, "Shape", h("output", {}, `${form.width}×${form.height}`)), h("div", { class: "chips" }, ratios)),
      slider("Length", form, "seconds", { min: 2, max: 10, fmt: (v) => `${v} s` }),
      h("div", { class: "field" }, h("label", {}, "Mode", h("output", {}, form.fast ? "one pass at full size" : "draft, upscale, refine")),
        h("div", { class: "chips" }, [["Quality", false], ["Fast", true]].map(([name, fast]) =>
          h("button", { class: `chip${form.fast === fast ? " on" : ""}`, onclick: () => { form.fast = fast; build(); } }, name)))),
      h("details", {}, h("summary", {}, "Advanced"), h("div", {},
        h("div", { class: "field" }, h("label", {}, "Negative prompt"), neg),
        slider("Frame rate", form, "fps", { min: 12, max: 30, fmt: (v) => `${v} fps` }),
        h("div", { class: "field" }, h("label", {}, "Seed"), seed))),
      h("div", { class: "go-row" }, go),
      recent,
    ].filter(Boolean));
  };
  go.onclick = () => {
    const { prompt, negative_prompt, width, height, seconds, fps, seed, image, fast } = form;
    const avatars = form.avatars?.length ? form.avatars : null;
    const shape = image && form.ratio === "Original" ? "original" : null; // the server sizes it from the image
    generate("video", form, { prompt, negative_prompt, width, height, shape, fps, frames: seconds * fps + 1, seed: seed === "" ? null : Number(seed), image, fast, avatars, face_lock: avatars ? form.face_lock : null }, go);
  };
  build();
  return studio("video", controls, {
    onReuse: reuse,
    cleanup: recent.cleanup,
    onInput: (p) => {  // a start image from another screen keeps its own shape
      Object.assign(form, { image: p.image, aspect: p.aspect });
      original();
      build();
    },
  });
}

// Avatars → "Use in Video": a clip of that person (a start frame is drawn first)
export function useAvatarInVideo(id) {
  Object.assign(form, { avatars: [id], image: null, prompt: "" });
  if (form.ratio === "Original") { form.ratio = "16:9"; [form.width, form.height] = SIZES["16:9"]; }
  location.hash = "video";
}
