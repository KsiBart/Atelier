// The shared two-column layout: a controls column (built by each view) and a canvas showing the
// selected result, the progress of the running job, and a strip of this kind's recent results.

import { api, jobsOf, state, subscribe } from "../store.js";
import { deleteButton, downloadButton, duration, h, lightbox, media, pct, toast } from "../ui.js";

const EMPTY = {
  image: ["Describe an image", "Write a prompt on the left and press Generate. Everything runs on this Mac."],
  video: ["Make a short video", "Write a scene, or add a start image to animate it. Videos include sound."],
  faceswap: ["Swap a face", "Add a source face and a target image or video. FaceFusion does the rest."],
};

let toOpen = null; // a result the Gallery asked to open here

// Opens a result in its own screen: shown on the canvas, its prompt and settings filled in on the left.
export function openInStudio(job, index = 0) {
  toOpen = { job, index };
  location.hash = job.kind;
}

// Copies a finished job's settings into a view's form. A missing value (no start image) clears the field;
// a missing number keeps the form's own value. sizes: the view's shape presets, to light the right chip.
export function restore(form, params, sizes = {}) {
  for (const [k, v] of Object.entries(params)) if (k in form && (v != null || typeof form[k] !== "number")) form[k] = v ?? (k === "seed" ? "" : v);
  if ("ratio" in form) form.ratio = Object.keys(sizes).find((r) => sizes[r][0] === form.width && sizes[r][1] === form.height) || "";
}

export function studio(kind, controls, { onReuse } = {}) {
  const opened = toOpen?.job.kind === kind ? toOpen : null;
  toOpen = null;
  // which result is on the canvas: a job and one of its outputs (a run can make up to 8 images, flipped with ‹ ›)
  let selected = { id: opened?.job.id || jobsOf(kind).find((j) => j.outputs.length)?.id, i: opened?.index || 0 };
  const previewed = new Set(); // running jobs already brought to the canvas when their first image arrived
  const stage = h("div", { class: "stage" });
  const strip = h("div", { class: "strip" });
  const flip = (d) => {
    const job = state.jobs.get(selected.id);
    if (job?.outputs.length > 1) { selected = { id: job.id, i: (selected.i + d + job.outputs.length) % job.outputs.length }; render(); }
  };
  const keys = (e) => {
    if (e.target.closest("input, textarea, select") || document.querySelector(".lightbox")) return;
    if (e.key === "ArrowLeft") flip(-1);
    if (e.key === "ArrowRight") flip(1);
  };
  document.addEventListener("keydown", keys);

  const render = () => {
    const jobs = jobsOf(kind);
    const sel = state.jobs.get(selected.id) || jobs.find((j) => j.outputs.length);
    const at = sel && sel.id === selected.id ? Math.min(selected.i, Math.max(0, (sel.outputs?.length || 1) - 1)) : 0;  // `sel &&`: with no done jobs both ids are undefined and === would pass
    const running = jobs.find((j) => j.state === "running" || j.state === "queued");
    stage.replaceChildren();
    if (sel?.outputs?.length) {
      const m = media(sel.outputs[at], { controls: true, autoplay: true });
      m.classList.add("result");
      m.ondblclick = () => lightbox(sel, { onReuse, index: at });
      stage.append(m, downloadButton(sel, { index: at }), deleteButton(sel, { index: at }));
      if (sel.outputs.length > 1 || sel.state === "running")
        stage.append(
          sel.outputs.length > 1 && h("button", { class: "nav-arrow prev", title: "Previous (←)", onclick: () => flip(-1) }, "‹"),
          sel.outputs.length > 1 && h("button", { class: "nav-arrow next", title: "Next (→)", onclick: () => flip(1) }, "›"),
          h("div", { class: "counter" }, `${at + 1} / ${sel.outputs.length}${sel.state === "running" ? ` · ${(sel.params.count || 1) - sel.outputs.length} still rendering` : ""}`));
    } else {
      const [title, text] = EMPTY[kind];
      stage.append(h("div", { class: "empty" }, h("img", { src: "assets/icon.svg" }), h("h2", {}, title), h("p", {}, text)));
    }
    if (running) stage.append(progressCard(running));
    strip.replaceChildren(
      ...jobs.slice(0, 40).flatMap((j) => {
        const live = j.state === "running" || j.state === "queued";
        if (!j.outputs.length)
          return live ? [h("div", { class: "thumb pending" }, j.state === "queued" ? "Queued" : pct(j.progress))] : [];
        // one tile per run: several images stack, a run still rendering shows its progress on top
        return [h("div", { class: `thumb${j.outputs.length > 1 ? " stack" : ""}${j.id === sel?.id ? " sel" : ""}`, title: j.params.prompt || "",
          onclick: () => { selected = { id: j.id, i: 0 }; onReuse?.(j); render(); }, ondblclick: () => lightbox(j, { onReuse, index: 0 }) },
          media(j.outputs[0]),
          j.outputs.length > 1 && h("span", { class: "count" }, j.outputs.length),
          live && h("span", { class: "live" }, pct(j.progress)))];
      }),
    );
  };

  const off = subscribe((what) => {
    if (what?.finished?.kind === kind) {
      const j = what.finished;
      if (j.state === "done") selected = { id: j.id, i: 0 };
      else if (j.state === "error") toast(j.error, true);
    }
    for (const j of jobsOf(kind))  // a run's first image: show it at once, so you can stop the run early
      if (j.state === "running" && j.outputs.length && !previewed.has(j.id)) { previewed.add(j.id); selected = { id: j.id, i: 0 }; }
    if (what === "jobs" || what?.finished) render();
  });
  render();
  if (opened) onReuse?.(opened);
  const root = h("div", { class: "studio" }, controls, h("section", { class: "canvas" }, stage, strip));
  root.cleanup = () => { off(); document.removeEventListener("keydown", keys); };
  return root;
}

function progressCard(job) {
  return h("div", { class: "progress-card" },
    h("div", { class: "top" },
      h("strong", {}, job.state === "queued" ? "Waiting in queue" : job.stage || "Starting"),
      h("span", { style: "color:var(--muted)" }, job.state === "running" ? `${pct(job.progress)} · ${duration(job)}` : ""),
      h("button", { class: "btn", onclick: () => api.cancel(job.id) }, "Cancel")),
    h("div", { class: "bar" }, h("i", { style: `width:${pct(job.progress)}` })));
}

// Model picker shared by the views. Shows only installed models and points to the Models screen otherwise.
export function modelPicker(kind, form) {
  const installed = state.models.filter((m) => m.kind === kind && m.status.state === "installed");
  if (!installed.length)
    return h("div", { class: "card" }, h("p", {}, "No model installed for this yet."), h("a", { class: "btn", href: "#models" }, "Open Models"));
  if (!installed.some((m) => m.id === form.model)) form.model = installed[0].id;
  if (installed.length === 1) return null;
  const chips = installed.map((m) =>
    h("button", { class: `chip${m.id === form.model ? " on" : ""}`, onclick: (e) => {
      form.model = m.id;
      Object.assign(form, m.defaults);
      chips.forEach((c) => c.classList.toggle("on", c === e.currentTarget));
      form.onModel?.();
    } }, m.name));
  return h("div", { class: "field" }, h("label", {}, "Model"), h("div", { class: "chips" }, chips));
}

export async function generate(kind, form, params, button) {
  button.disabled = true;
  try {
    await api.submit(kind, form.model, params);
  } catch (e) {
    toast(e.message, true);
  } finally {
    setTimeout(() => (button.disabled = false), 400);
  }
}
