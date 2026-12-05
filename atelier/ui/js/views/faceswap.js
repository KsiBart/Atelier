import { api, jobsOf, state, subscribe } from "../store.js";
import { button, icon, makeRow } from "../kit.js";
import { h, isVideo, toast } from "../ui.js";
import { generate, modelPicker, restore, studio } from "./studio.js";

const form = { model: "facefusion", source: null, target: null, enhance: true };
// upload name -> {label: the file's own name or the example's label, size: bytes, sample: example file}; also sent with
// the job (source_name, target_name), so a run keeps its names after a restart and in the strip
const names = {};
let samples = []; // assets/samples/index.json: fictional people and scenes
const loaded = fetch("assets/samples/index.json").then((r) => (r.ok ? r.json() : [])).catch(() => []).then((list) => (samples = list));

const SWAP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7h11l-3-3M17 17H6l3 3"/></svg>';

const KB = 1024, MB = KB * KB;
const size = (b) => (b >= MB ? `${(b / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(b / KB))} KB`);
const kindOf = (name) => (isVideo(name) ? "Video" : "Photo");
export const nameOf = (name) => names[name]?.label || "";

// Face or Target: the picture, its name and kind, "Change" to pick another; drop a file on it too.
function pickCard({ label, key, accept, empty }) {
  const input = h("input", { type: "file", accept, hidden: true });
  const choose = () => input.click();
  const take = async (file) => {
    if (!file) return;
    if (key === "source" && !file.type.startsWith("image/")) return toast("The face needs to be a photo", true);
    show(URL.createObjectURL(file), file.type.startsWith("video/"), "Uploading…");
    try {
      const { name } = await api.upload(file);
      names[name] = { label: file.name, size: file.size };
      form[key] = name;
    } catch (e) {
      toast(`Upload failed: ${e.message}`, true);
    }
    build();
  };
  input.onchange = () => take(input.files[0]);
  const thumb = h("button", { type: "button", class: "fs-thumb", "data-k": `${key}-pick`, "aria-label": `${form[key] ? "Change" : "Choose"} the ${label.toLowerCase()}`, onclick: choose });
  const name = h("span", { class: "fs-name" });
  const show = (url, video, text, meta) => {
    thumb.replaceChildren(video ? h("video", { src: url, muted: true, autoplay: true, loop: true, playsinline: true }) : h("img", { src: url, alt: "" }));
    name.replaceChildren(text, meta ? h("small", {}, meta) : "");
  };
  const n = form[key];
  if (n) show(`/uploads/${encodeURIComponent(n)}`, isVideo(n), nameOf(n) || `Your ${kindOf(n).toLowerCase()}`, [kindOf(n), names[n]?.size && size(names[n].size)].filter(Boolean).join(" · "));
  else {
    thumb.append(h("span", { class: "fs-empty" }, icon("plus"), h("span", {}, empty), h("small", {}, "Drop a file or click")));
    name.append("Nothing chosen");
    name.classList.add("none");
  }
  const card = h("div", { class: "fs-card" },
    h("div", { class: "fs-label" }, label), input, thumb,
    h("div", { class: "fs-foot" }, name, n && h("button", { type: "button", class: "fs-link", "data-k": `${key}-change`, "aria-label": `Change the ${label.toLowerCase()}`, onclick: choose }, "Change")));
  card.ondragover = (e) => (e.preventDefault(), card.classList.add("over"));
  card.ondragleave = () => card.classList.remove("over");
  card.ondrop = (e) => { e.preventDefault(); card.classList.remove("over"); take(e.dataTransfer.files[0]); };
  return card;
}

// A ready-made input: a face fills Face, a scene fills Target
async function useSample(x, key) {
  try {
    const { name } = await api.useSample(x.file);
    names[name] = { label: x.label, sample: x.file };
    form[key] = name;
    build();
  } catch (e) { toast(e.message, true); }
}

// Examples in two labelled rows, each picture with its caption
function examples() {
  if (!samples.length) return null;
  const row = (title, use, key) => {
    const list = samples.filter((x) => x.use.includes(use));
    return list.length > 0 && h("div", { class: "fs-ex-row", role: "group", "aria-label": `Example ${title.toLowerCase()}` },
      h("span", { class: "fs-ex-k", "aria-hidden": "true" }, title),
      list.map((x) => {
        const on = names[form[key]]?.sample === x.file;
        return h("button", { type: "button", class: `fs-ex${on ? " on" : ""}`, "aria-pressed": String(on), "data-k": `ex-${x.file}`,
          title: `Use ${x.label} as the ${key === "source" ? "face" : "target"}`, onclick: () => useSample(x, key) },
          h("img", { src: `assets/samples/${x.file}`, alt: "", loading: "lazy" }), h("span", {}, x.label));
      }));
  };
  return h("div", { class: "fs-examples" }, h("div", { class: "fs-sec" }, "Examples · fictional people"), row("Faces", "face", "source"), row("Scenes", "target", "target"));
}

const installed = () => state.models.find((m) => m.id === form.model)?.status.state === "installed";

// "About 20 s": the last swaps of the same kind on this Mac, else a typical time
function estimate(video) {
  const past = jobsOf("faceswap").filter((j) => j.state === "done" && j.started && j.finished && isVideo(j.params.target || "") === video && j.params.enhance === form.enhance).slice(0, 5);
  const s = past.length ? past.reduce((a, j) => a + j.finished - j.started, 0) / past.length : video ? 90 : form.enhance ? 20 : 15;
  return s < 60 ? `${Math.max(5, Math.round(s / 5) * 5)} s` : `${Math.round(s / 60)} min`;
}

// What Swap face will do, or why it can't yet: [line, disabled]
function why() {
  const ff = state.models.find((m) => m.id === form.model);
  if (!installed()) return [ff?.status.state === "downloading" ? "FaceFusion is downloading. Add a face and a picture meanwhile." : "Install FaceFusion first, then add a face and a picture.", true];
  if (!form.source && !form.target) return ["Add a face and a photo or video", true];
  if (!form.source) return ["Add a face", true];
  if (!form.target) return ["Add a photo or video to put the face in", true];
  const busy = [...state.jobs.values()].filter((j) => j.state === "running" || j.state === "queued");
  if (busy.length === 1 && busy[0].state === "running") return [`One ${busy[0].kind === "faceswap" ? "swap" : "job"} is running · this one joins the queue`, false];
  if (busy.length) return [`${busy.length} ${busy.length === 1 ? "job" : "jobs"} ahead · this one joins the queue`, false];
  const video = isVideo(form.target);
  return [`About ${estimate(video)} · ${video ? "video" : "photo"} · the result goes to Gallery`, false];
}

const go = button("make", "Swap face", { kbd: "⌘↩" });
const goRow = makeRow(go);
goRow.classList.add("fs-go");
const controls = h("div", { class: "controls fs-controls" });
function build() {
  const back = document.activeElement?.dataset?.k; // a rebuild keeps keyboard focus on the same control
  const enhance = h("input", { type: "checkbox", checked: form.enhance, "data-k": "enhance" });
  enhance.onchange = () => { form.enhance = enhance.checked; goRow.setReason(...why()); };
  const flip = !form.source && !form.target ? "Add a face or a target first" : isVideo(form.target || "") ? "A video can't be the face" : "";
  controls.replaceChildren(...[
    h("h1", {}, "Face Swap"),
    h("p", { class: "sub" }, "Put a face onto a photo or video. Use your own face or people who agreed to it."),
    modelPicker("faceswap", form),
    h("div", { class: "fs-pair" },
      pickCard({ label: "Face", key: "source", accept: "image/*", empty: "A clear, front-facing photo" }),
      h("button", { type: "button", class: "fs-swap", html: SWAP, "data-k": "flip", title: flip || "Swap Face and Target", "aria-label": "Swap Face and Target", disabled: !!flip,
        onclick: () => { [form.source, form.target] = [form.target, form.source]; build(); } }),
      pickCard({ label: "Target", key: "target", accept: "image/*,video/*", empty: "A photo or video" })),
    examples(),
    h("label", { class: "fs-toggle" }, enhance, h("span", {}, "Enhance face detail", h("small", {}, "Sharper skin and eyes, about 5 s more"))),
    goRow,
  ].filter(Boolean));
  goRow.setReason(...why());
  if (back && !controls.contains(document.activeElement)) controls.querySelector(`[data-k="${back}"]`)?.focus();
}
go.onclick = () => {
  const [text, off] = why();
  if (off) return toast(text, true);
  const p = { source: form.source, target: form.target, enhance: form.enhance };
  generate("faceswap", form, { ...p, source_name: nameOf(p.source) || null, target_name: nameOf(p.target) || null }, go);
};

// A run's names come back with it (Reuse, a strip click)
function remember(p) {
  for (const k of ["source", "target"]) if (p[k] && p[`${k}_name`] && !names[p[k]]) names[p[k]] = { label: p[`${k}_name`] };
}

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
  loaded.then(() => controls.isConnected && !controls.querySelector(".fs-examples") && build());
  const root = studio("faceswap", controls, {
    onReuse: (job) => { restore(form, job.params); remember(job.params); build(); },
    onInput: (p) => { form.target = p.target; build(); },
  });
  const stage = root.querySelector(".stage");
  const watch = new MutationObserver(() => beforeAfter(stage));
  watch.observe(stage, { childList: true });
  beforeAfter(stage);
  let was = installed();
  const off = subscribe((what) => {
    if (what === "models" && installed() !== was) { was = installed(); build(); }
    else if (what === "jobs" || what === "models") goRow.setReason(...why());
  });
  const keys = (e) => { // ⌘↩ swaps from anywhere on this screen
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !document.querySelector("dialog[open], .menu, .lightbox")) { e.preventDefault(); go.click(); }
  };
  document.addEventListener("keydown", keys);
  const cleanup = root.cleanup;
  root.cleanup = () => { watch.disconnect(); off(); document.removeEventListener("keydown", keys); cleanup?.(); };
  return root;
}
