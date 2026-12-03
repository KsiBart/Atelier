import { dropZone, h, slider } from "../ui.js";
import { generate, modelPicker, promptExamples, restore, studio } from "./studio.js";

const SIZES = { "16:9": [1280, 704], "9:16": [704, 1280], "1:1": [960, 960], "3:2": [768, 512] };
const form = { model: null, prompt: "", negative_prompt: "", ratio: "16:9", width: 1280, height: 704, seconds: 5, fps: 24, seed: "", image: null, fast: false };

export function videoView() {
  const go = h("button", { class: "btn primary" }, "Generate video");
  const controls = h("div", { class: "controls" });
  const build = () => {
    const prompt = h("textarea", { placeholder: "Describe the scene, the motion and the camera. Mention sounds and speech too." }, form.prompt);
    prompt.oninput = () => (form.prompt = prompt.value);
    prompt.onkeydown = (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) go.click(); }; // a handler that returns false cancels the key
    const neg = h("input", { type: "text", placeholder: "Things to avoid (optional)", value: form.negative_prompt });
    neg.oninput = () => (form.negative_prompt = neg.value);
    const seed = h("input", { type: "number", placeholder: "Random", value: form.seed });
    seed.oninput = () => (form.seed = seed.value);
    const ratios = Object.keys(SIZES).map((r) =>
      h("button", { class: `chip${r === form.ratio ? " on" : ""}`, onclick: () => { form.ratio = r; [form.width, form.height] = SIZES[r]; build(); } }, r));
    controls.replaceChildren(...[
      h("h1", {}, "Video"),
      h("p", { class: "sub" }, "Realistic short clips with sound, from text or a start image."),
      modelPicker("video", Object.assign(form, { onModel: build })),
      h("div", { class: "field" }, h("label", {}, "Prompt", promptExamples("video", form, SIZES, build), h("output", {}, "⌘↩ to generate")), prompt),
      h("div", { class: "field" }, h("label", {}, "Start image (optional)"),
        dropZone({ label: "Animate an image", value: form.image, onChange: (n) => (form.image = n), examples: "start" })),
      h("div", { class: "field" }, h("label", {}, "Shape", h("output", {}, `${form.width}×${form.height}`)), h("div", { class: "chips" }, ratios)),
      slider("Length", form, "seconds", { min: 2, max: 10, fmt: (v) => `${v} s` }),
      h("div", { class: "field" }, h("label", {}, "Mode", h("output", {}, form.fast ? "one pass at full size" : "draft, upscale, refine")),
        h("div", { class: "chips" }, [["Quality", false], ["Fast", true]].map(([name, fast]) =>
          h("button", { class: `chip${form.fast === fast ? " on" : ""}`, onclick: () => { form.fast = fast; build(); } }, name)))),
      h("details", {}, h("summary", {}, "Advanced"), h("div", {},
        h("div", { class: "field" }, h("label", {}, "Negative prompt"), neg),
        slider("Frame rate", form, "fps", { min: 12, max: 30, fmt: (v) => `${v} fps` }),
        h("div", { class: "field" }, h("label", {}, "Seed"), seed))),
      h("div", { class: "sticky-go" }, go),
    ].filter(Boolean));
  };
  go.onclick = () => {
    const { prompt, negative_prompt, width, height, seconds, fps, seed, image, fast } = form;
    generate("video", form, { prompt, negative_prompt, width, height, fps, frames: seconds * fps + 1, seed: seed === "" ? null : Number(seed), image, fast }, go);
  };
  build();
  return studio("video", controls, {
    onReuse: (job) => { restore(form, { ...job.params, model: job.model, seconds: Math.round((job.params.frames - 1) / job.params.fps) }, SIZES); build(); },
    onInput: (p) => {  // a start image from another screen: the shape closest to its aspect ratio
      const ratio = Object.keys(SIZES).reduce((a, b) => (Math.abs(SIZES[a][0] / SIZES[a][1] - p.aspect) <= Math.abs(SIZES[b][0] / SIZES[b][1] - p.aspect) ? a : b));
      Object.assign(form, { image: p.image, ratio, width: SIZES[ratio][0], height: SIZES[ratio][1] });
      build();
    },
  });
}
