import { api, jobsOf } from "../store.js";
import { h, isVideo, toast } from "../ui.js";
import { generate, modelPicker, restore, studio } from "./studio.js";

const form = { model: "facefusion", source: null, target: null, enhance: true };
const names = {}; // upload id -> the file's own name, to show under its card
let samples; // assets/samples/index.json, loaded once

const ARROW = '<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const ADD = '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>';

// Face or Target: a card with the picture and its name, "Change" to pick another; a drop target too.
function pickCard({ label, key, accept, empty }) {
  const input = h("input", { type: "file", accept, hidden: true });
  const choose = () => input.click();
  const set = (name, shown) => { form[key] = name; if (shown) names[name] = shown; build(); };
  const take = async (file) => {
    if (!file) return;
    preview(URL.createObjectURL(file), file.type.startsWith("video/"), "Uploading…");
    try {
      const { name } = await api.upload(file);
      set(name, file.name);
    } catch (e) {
      toast(`Upload failed: ${e.message}`, true);
      build();
    }
  };
  input.onchange = () => take(input.files[0]);
  const thumb = h("button", { class: "pick-thumb", title: `Choose the ${label.toLowerCase()}`, "aria-label": `${form[key] ? "Change" : "Choose"} the ${label.toLowerCase()}`, onclick: choose });
  const name = h("span", { class: "pick-name" });
  const preview = (url, video, text) => {
    thumb.replaceChildren(video ? h("video", { src: url, muted: true, autoplay: true, loop: true, playsinline: true }) : h("img", { src: url, alt: "" }));
    name.textContent = text;
  };
  if (form[key]) preview(`/uploads/${encodeURIComponent(form[key])}`, isVideo(form[key]), names[form[key]] || form[key]);
  else thumb.append(h("span", { class: "pick-empty" }, h("span", { html: ADD }), empty));
  const card = h("div", { class: "pick-card" },
    h("div", { class: "pick-label" }, label), input, thumb,
    h("div", { class: "pick-foot" }, name, form[key] && h("button", { class: "link", onclick: choose }, "Change")));
  card.ondragover = (e) => (e.preventDefault(), card.classList.add("over"));
  card.ondragleave = () => card.classList.remove("over");
  card.ondrop = (e) => { e.preventDefault(); card.classList.remove("over"); take(e.dataTransfer.files[0]); };
  return card;
}

// One row of ready-made inputs (fictional people): a face fills Face, a scene fills Target
function examples() {
  const row = h("div", { class: "field" });
  (samples ??= fetch("assets/samples/index.json").then((r) => (r.ok ? r.json() : [])).catch(() => [])).then((list) => {
    const mine = list.filter((x) => x.use.includes("face") || x.use.includes("target"));
    if (mine.length) row.replaceChildren(h("label", {}, "Or try an example"), h("div", { class: "examples" }, mine.map((x) => {
      const key = x.use.includes("face") ? "source" : "target";
      return h("button", { title: `${x.label} · use as the ${key === "source" ? "face" : "target"}`, onclick: async () => {
        try {
          const { name } = await api.useSample(x.file);
          form[key] = name;
          names[name] = x.label;
          build();
        } catch (e) { toast(e.message, true); }
      } }, h("img", { src: `assets/samples/${x.file}`, alt: x.label, loading: "lazy" }));
    })));
  });
  return row;
}

const go = h("button", { class: "btn primary make" }, "Swap face");
const controls = h("div", { class: "controls" });
function build() {
  const enhance = h("input", { type: "checkbox", checked: form.enhance });
  enhance.onchange = () => (form.enhance = enhance.checked);
  controls.replaceChildren(...[
    h("h1", {}, "Face Swap"),
    h("p", { class: "sub" }, "Put a face onto a photo or video. Use your own face or people who agreed to it."),
    modelPicker("faceswap", form),
    h("div", { class: "pick-pair" },
      pickCard({ label: "Face", key: "source", accept: "image/*", empty: "A clear, front-facing photo" }),
      h("span", { class: "pick-arrow", "aria-hidden": "true", html: ARROW }),
      pickCard({ label: "Target", key: "target", accept: "image/*,video/*", empty: "The photo or video whose face gets replaced" })),
    examples(),
    h("label", { class: "toggle" }, enhance, "Enhance face detail"),
    h("div", { class: "sticky-go" }, go),
  ].filter(Boolean));
}
go.onclick = () => {
  if (!form.source || !form.target) return toast("Add a face and a target first", true);
  generate("faceswap", form, { source: form.source, target: form.target, enhance: form.enhance }, go);
};

// Before/after on a picture result: the target as it was under the result, a handle to drag (or arrow keys).
// The canvas belongs to studio.js and redraws itself, so the result is wrapped again whenever it lands back on the stage.
const wrapped = new WeakMap();
function beforeAfter(stage) {
  const img = [...stage.children].find((el) => el.matches("img.result:not(.live)"));
  if (!img) return;
  let wrap = wrapped.get(img);
  if (!wrap) {
    const path = decodeURIComponent(new URL(img.src).pathname.replace(/^\/outputs\//, ""));
    const job = jobsOf("faceswap").find((j) => j.outputs.includes(path));
    const target = job?.params.target;
    if (!target || isVideo(target)) return;
    const range = h("input", { type: "range", min: 0, max: 100, value: 50, "aria-label": "Before and after: drag to compare" });
    wrap = h("div", { class: "before-after", style: "--pos:50%" },
      h("img", { class: "before", src: `/uploads/${encodeURIComponent(target)}`, alt: "Before", onerror: () => wrap.classList.add("no-before") }),
      h("span", { class: "ba-line", "aria-hidden": "true" }, h("i", {}, "‹›")),
      h("span", { class: "ba-tag left" }, "Before"), h("span", { class: "ba-tag right" }, "After"),
      range);
    range.oninput = () => wrap.style.setProperty("--pos", `${range.value}%`);
    range.ondblclick = () => img.dispatchEvent(new MouseEvent("dblclick")); // the full-size preview, as on other results
    wrapped.set(img, wrap);
  }
  img.replaceWith(wrap);
  wrap.prepend(img);
}

export function faceswapView() {
  build();
  const root = studio("faceswap", controls, {
    onReuse: (job) => { restore(form, job.params); build(); },
    onInput: (p) => { form.target = p.target; build(); },
  });
  const stage = root.querySelector(".stage");
  const watch = new MutationObserver(() => beforeAfter(stage));
  watch.observe(stage, { childList: true });
  beforeAfter(stage);
  const cleanup = root.cleanup;
  root.cleanup = () => { watch.disconnect(); cleanup?.(); };
  return root;
}
