import { dropZone, h, toast } from "../ui.js";
import { generate, modelPicker, studio } from "./studio.js";

const form = { model: "facefusion", source: null, target: null, enhance: true };

export function faceswapView() {
  const go = h("button", { class: "btn primary" }, "Swap face");
  const enhance = h("input", { type: "checkbox", checked: form.enhance });
  enhance.onchange = () => (form.enhance = enhance.checked);
  const controls = h("div", { class: "controls" },
    h("h1", {}, "Face Swap"),
    h("p", { class: "sub" }, "Put a face onto a photo or video. Use your own face or people who agreed to it."),
    modelPicker("faceswap", form),
    h("div", { class: "field" }, h("label", {}, "Face"),
      dropZone({ label: "Source face", hint: "A clear, front-facing photo", value: form.source, onChange: (n) => (form.source = n) })),
    h("div", { class: "field" }, h("label", {}, "Target"),
      dropZone({ label: "Photo or video", accept: "image/*,video/*", hint: "The face in this file gets replaced", value: form.target, onChange: (n) => (form.target = n) })),
    h("label", { class: "toggle" }, enhance, "Enhance face detail"),
    h("div", { class: "sticky-go" }, go),
  );
  go.onclick = () => {
    if (!form.source || !form.target) return toast("Add a face and a target first", true);
    generate("faceswap", form, { source: form.source, target: form.target, enhance: form.enhance }, go);
  };
  return studio("faceswap", controls);
}
