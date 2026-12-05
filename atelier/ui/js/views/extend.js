// "Extend…" on an image result: pick a shape (or a margin all round), optionally say what the new area shows.
// The original stays in the middle with its own pixels; Qwen-Image paints the rest (engines/outpaint.py).
// Like Upscale, it starts at once and the result joins the Image strip, marked Extended.

import { api, state } from "../store.js";
import { h, toast } from "../ui.js";

const SHAPES = ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"];
const MODELS = ["qwen-image-2.1", "qwen-image-2.1-turbo"]; // the full model first: better borders

export function extendButton(job, index = 0) {
  const prompt = h("input", { type: "text", placeholder: "What the new area shows (optional)", onclick: (e) => e.stopPropagation() });
  const go = (shape) => async (e) => {
    e.stopPropagation();
    pop.hidden = true;
    const model = MODELS.find((id) => state.models.find((m) => m.id === id)?.status.state === "installed");
    if (!model) return toast("Install Qwen-Image 2.1 in Models to extend pictures", true);
    try {
      const { name } = await api.useResult(job.id, index);
      await api.submit("image", model, { image: name, extend: { shape }, prompt: prompt.value.trim() });
      toast(shape === "margin" ? "Extending all round…" : `Extending to ${shape}…`);
    } catch (err) {
      toast(err.message, true);
    }
  };
  const pop = h("div", { class: "extend-pop", hidden: true }, prompt,
    h("div", { class: "use-row" }, ...SHAPES.map((s) => h("button", { class: "use", onclick: go(s) }, s)),
      h("button", { class: "use", title: "The same shape, an eighth larger on every side", onclick: go("margin") }, "Margin")));
  const toggle = (e) => { e.stopPropagation(); pop.hidden = !pop.hidden; if (!pop.hidden) prompt.focus(); };
  return [h("button", { class: "use", title: "Make the picture wider or taller: the scene continues into the new area, the original stays as it is", onclick: toggle }, "Extend…"), pop];
}
