import { state } from "../store.js";
import { dropZone, h, slider } from "../ui.js";
import { generate, modelPicker, promptExamples, restore, studio } from "./studio.js";

const SIZES = { "1:1": [1024, 1024], "4:3": [1184, 880], "3:4": [880, 1184], "16:9": [1360, 768], "9:16": [768, 1360], "2K": [2048, 2048] };

// Kept across tab switches so the prompt is never lost.
const form = { model: null, prompt: "", negative_prompt: "", ratio: "1:1", width: 1024, height: 1024, steps: 40, guidance: 1, seed: "", count: 1, image: null, strength: 0.6 };

export function imageView() {
  const go = h("button", { class: "btn primary" }, "Generate");
  const controls = h("div", { class: "controls" });
  const build = () => {
    const picker = modelPicker("image", Object.assign(form, { onModel: build }));
    const m = state.models.find((x) => x.id === form.model);
    const prompt = h("textarea", { placeholder: "A cinematic portrait of…", autofocus: true }, form.prompt);
    prompt.oninput = () => (form.prompt = prompt.value);
    prompt.onkeydown = (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) go.click(); }; // a handler that returns false cancels the key
    const neg = h("input", { type: "text", placeholder: "Things to avoid (optional)", value: form.negative_prompt });
    neg.oninput = () => (form.negative_prompt = neg.value);
    const seed = h("input", { type: "number", placeholder: "Random", value: form.seed });
    seed.oninput = () => (form.seed = seed.value);
    const ratios = Object.keys(SIZES).map((r) =>
      h("button", { class: `chip${r === form.ratio ? " on" : ""}`, onclick: () => { form.ratio = r; [form.width, form.height] = SIZES[r]; build(); } }, r));
    controls.replaceChildren(...[
      h("h1", {}, "Image"),
      h("p", { class: "sub" }, m ? m.description : "Text to image"),
      picker,
      h("div", { class: "field" }, h("label", {}, "Prompt", promptExamples("image", form, SIZES, build), h("output", {}, "⌘↩ to generate")), prompt),
      h("div", { class: "field" }, h("label", {}, "Shape", h("output", {}, `${form.width}×${form.height}`)), h("div", { class: "chips" }, ratios)),
      slider("Images", form, "count", { min: 1, max: 8 }),
      h("details", {}, h("summary", {}, "Advanced"), h("div", {},
        h("div", { class: "field" }, h("label", {}, "Negative prompt"), neg),
        slider("Steps", form, "steps", { min: 4, max: 80 }),
        slider("Guidance", form, "guidance", { min: 1, max: 8, step: 0.5, fmt: (v) => (v === 1 ? "off" : v) }),
        h("div", { class: "field" }, h("label", {}, "Seed"), seed),
        h("div", { class: "field" }, h("label", {}, "Start from image"),
          dropZone({ label: "Image to image", value: form.image, onChange: (n) => (form.image = n), examples: "start" })),
        slider("Change amount", form, "strength", { min: 0.1, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` }))),
      h("div", { class: "sticky-go" }, go),
    ].filter(Boolean));
  };
  go.onclick = () => {
    const { prompt, negative_prompt, width, height, steps, guidance, seed, count, image, strength } = form;
    generate("image", form, { prompt, negative_prompt, width, height, steps, guidance, seed: seed === "" ? null : Number(seed), count, image, strength: image ? strength : null }, go);
  };
  build();
  return studio("image", controls, {
    onReuse: (job) => { restore(form, { ...job.params, model: job.model }, SIZES); build(); },
    onInput: (p) => { restore(form, p, SIZES); build(); },
  });
}
