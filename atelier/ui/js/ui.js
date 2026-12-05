// Small DOM helpers shared by all views. No framework: `h(tag, props, ...children)` builds elements.

import { api, likeness, state, teamOf } from "./store.js";
import { button, modelName, trashResult } from "./kit.js";
import { lightboxActions, nth, plainPrompt } from "./views/studio.js";

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c)); // any depth: lists of [dt, dd] pairs too
  return el;
}

let toastTimer;
// `action` {label, run}: a button in the toast (Undo), shown for 8 s
export function toast(text, error = false, action = null) {
  const el = document.getElementById("toast");
  const back = document.activeElement; // Undo hides the toast: focus goes back where it was, not to a hidden button
  el.replaceChildren(text, ...(action ? [h("button", { class: "toast-act", onclick: () => { el.className = "toast"; action.run(); if (back?.isConnected && back !== document.body) back.focus(); else document.activeElement?.blur(); } }, action.label)] : []));
  el.className = `toast show${error ? " err" : ""}${action ? " has-act" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = "toast"; el.querySelector(".toast-act")?.remove(); }, action ? 8000 : error ? 6000 : 2600); // a hidden Undo must not stay reachable
}

export const gb = (bytes) => `${(bytes / 2 ** 30).toFixed(1)} GB`;
export const pct = (x) => `${Math.round(x * 100)}%`;
export const isVideo = (path) => /\.(mp4|mov|webm|m4v|mkv)$/i.test(path);
export const mediaUrl = (path) => `/outputs/${path.split("/").map(encodeURIComponent).join("/")}`;

const DOWNLOAD_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/></svg>';

// Saves a result where the user picks (Downloads first). In a plain browser (--server) it is a normal download.
export function downloadButton(job, { label = "", cls = "dl", index = 0 } = {}) { // index null: every image of the run
  return h("button", { class: cls, title: "Download", "aria-label": label ? null : "Download", html: DOWNLOAD_ICON + (label ? `<span>${label}</span>` : ""), onclick: async (e) => {
    e.stopPropagation();
    if (!state.settings?.can_save) return h("a", { href: mediaUrl(job.outputs[index ?? 0]), download: "" }).click();
    try {
      const { saved } = await api.save(job.id, index);
      if (saved.length) toast(`Saved ${saved.length > 1 ? `${saved.length} files ` : ""}to ${saved[0].replace(/^\/Users\/[^/]+/, "~").replace(/\/[^/]+$/, "")}`);
    } catch (err) {
      toast(err.message, true);
    }
  } });
}

const TRASH_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';

// Deletes one result from the app and the disk. First click arms it ("Delete?"), a second click within 3 s deletes.
export function deleteButton(job, { index = 0, label = "", cls = "dl del", onDone, title = "Delete from the app and the disk" } = {}) {
  let armed;
  const btn = h("button", { class: cls, title, html: TRASH_ICON + (label ? `<span>${label}</span>` : ""), onclick: async (e) => {
    e.stopPropagation();
    if (!armed) {
      btn.classList.add("armed");
      btn.innerHTML = TRASH_ICON + "<span>Delete?</span>";
      armed = setTimeout(() => { armed = null; btn.classList.remove("armed"); btn.innerHTML = TRASH_ICON + (label ? `<span>${label}</span>` : ""); }, 3000);
      return;
    }
    clearTimeout(armed);
    try {
      await api.remove(job.id, index);
      onDone?.();
    } catch (err) {
      toast(err.message, true);
    }
  } });
  return btn;
}

export function duration(job) {
  if (!job.started) return "";
  const s = ((job.finished || Date.now() / 1000) - job.started) | 0;
  return s >= 60 ? `${(s / 60) | 0}m ${s % 60}s` : `${s}s`;
}

export function media(path, { controls = false, autoplay = false } = {}) {
  const src = mediaUrl(path);
  return isVideo(path)
    ? h("video", { src: autoplay ? src : `${src}#t=0.1`, controls, autoplay, loop: autoplay, muted: !controls, playsinline: true, preload: "metadata" }) // #t: WebKit draws no frame for a paused thumbnail otherwise
    // The big view gets its own URL: WebKit otherwise reuses a thumbnail's small decode and shows the image at thumbnail size.
    : h("img", autoplay ? { src: `${src}?view`, alt: "" } : { src, loading: "lazy", alt: "" });
}

// Drop zone that uploads the chosen file and calls onChange(storedName | null).
let examplesList; // assets/samples/index.json: [{file, label, use: ["face" | "target" | "start" | "scene"]}], loaded once

// Drop zone that uploads the chosen file and calls onChange(storedName | null). `examples` ("face", "target" or
// "start") adds a row of ready-made example inputs under it (generated by Atelier, fictional people only).
export function dropZone({ label, accept = "image/*", hint = "", value = null, onChange, examples }) {
  const input = h("input", { type: "file", accept, hidden: true });
  const zone = h("div", { class: "drop", tabindex: 0 });
  const render = (name, localUrl) => {
    zone.replaceChildren(input);
    if (name) {
      const url = localUrl || `/uploads/${name}`;
      zone.append(
        isVideo(name) ? h("video", { src: url, muted: true, autoplay: true, loop: true }) : h("img", { src: url }),
        h("button", { class: "clear", title: "Remove", onclick: (e) => { e.stopPropagation(); render(null); onChange(null); } }, "×"),
      );
    } else zone.append(h("div", {}, label, h("small", {}, hint || "Drop a file or click to choose")));
  };
  const take = async (file) => {
    if (!file) return;
    render("uploading" + file.name.slice(file.name.lastIndexOf(".")), URL.createObjectURL(file));
    try {
      const { name } = await api.upload(file);
      onChange(name);
    } catch (e) {
      toast(`Upload failed: ${e.message}`, true);
      render(null);
      onChange(null);
    }
  };
  zone.onclick = () => input.click();
  input.onchange = () => take(input.files[0]);
  zone.ondragover = (e) => (e.preventDefault(), zone.classList.add("over"));
  zone.ondragleave = () => zone.classList.remove("over");
  zone.ondrop = (e) => { e.preventDefault(); zone.classList.remove("over"); take(e.dataTransfer.files[0]); };
  render(value);
  if (!examples) return zone;
  const row = h("div", { class: "examples" });
  (examplesList ??= fetch("assets/samples/index.json").then((r) => (r.ok ? r.json() : [])).catch(() => [])).then((list) => {
    const mine = list.filter((x) => x.use.includes(examples));
    if (mine.length) row.replaceChildren(h("small", {}, "Or try an example"), ...mine.map((x) =>
      h("button", { title: x.label, onclick: async () => {
        try {
          const { name } = await api.useSample(x.file);
          render(name);
          onChange(name);
        } catch (e) { toast(e.message, true); }
      } }, h("img", { src: `assets/samples/${x.file}`, alt: x.label, loading: "lazy" }))));
  });
  return h("div", {}, zone, row);
}

// Labelled range slider bound to obj[key].
export function slider(label, obj, key, { min, max, step = 1, fmt = (v) => v }) {
  const out = h("output", {}, fmt(obj[key]));
  const input = h("input", { type: "range", min, max, step, value: obj[key] });
  input.oninput = () => { obj[key] = Number(input.value); out.textContent = fmt(obj[key]); };
  return h("div", { class: "field" }, h("label", {}, label, out), input);
}

// A result full size with its details in plain words (board 1-lightbox-details): ✕ Close (esc), "2 of 9 · ← →", the
// prompt with Copy, Reuse settings as the main button, Download and Show in Finder, the details, the toolbar's two
// groups of actions, Move to Trash last (with Undo).
export function lightbox(job, { onReuse, index = 0, back = document.activeElement } = {}) {
  const p = job.params, many = job.outputs.length > 1, path = job.outputs[index] || "";
  const keys = (e) => {
    if (e.target.closest?.("input, textarea, .menu, .extend-pop")) return;
    if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (many && e.key === "ArrowLeft") go(-1);
    else if (many && e.key === "ArrowRight") go(1);
    else if (e.key === "Backspace" && e.metaKey) { e.preventDefault(); trash(); }
    else if (e.key === "Tab") { // focus stays inside
      const f = [...box.querySelectorAll("button:not(:disabled), a[href], [tabindex='0']")].filter((x) => x.offsetParent);
      if (e.shiftKey ? document.activeElement === f[0] : document.activeElement === f.at(-1)) { e.preventDefault(); (e.shiftKey ? f.at(-1) : f[0]).focus(); }
      return;
    } else return;
    e.stopPropagation();
  };
  const close = (refocus = true) => { document.removeEventListener("keydown", keys, true); box.remove(); if (refocus) back?.focus?.(); };
  const go = (d) => { close(false); lightbox(job, { onReuse, back, index: (index + d + job.outputs.length) % job.outputs.length }); }; // focus still returns to the opener
  // to the Trash, then the next picture of the run (the one that moved into this place), or close with none left
  const trash = async () => {
    if (!(await trashResult(job, index))) return;
    const left = state.jobs.get(job.id);
    if (!left?.outputs.length) return close();
    close(false);
    lightbox(left, { onReuse, back, index: Math.min(index, left.outputs.length - 1) });
  };
  document.addEventListener("keydown", keys, true);
  const team = teamOf(p), ids = (p.identity || []).some((x) => x != null);
  const made = new Date((job.finished || job.created) * 1000);
  const when = made.toDateString() === new Date().toDateString() ? `today ${made.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
    : made.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const seed = typeof p.seed === "number" ? (p.extend ? p.seed : p.seed + nth(path)) : null;
  const rows = [
    ["Model", modelName(job.model)],
    ["Size", p.width && `${p.width} × ${p.height}`],
    ["Seed", seed],
    ["Steps", job.kind === "image" && p.steps],
    ["Style", p.style],
    ["Avatars", team.length && team.map((id) => state.avatars.find((x) => x.id === id)?.name || "deleted").join(", ")],
    ["Likeness", ids && Object.entries(likeness(p, index)).map(([id, x]) => `${team.length > 1 ? `${state.avatars.find((a) => a.id === id)?.name || "?"} ` : ""}${x == null ? "no face" : x.toFixed(2)}`).join(" · ")],
    ["Face lock", p.face_lock_note],
    ["Extend", p.extend_note],
    ["Made in", [duration(job), when].filter(Boolean).join(" · ")],
  ].filter(([, v]) => v != null && v !== "" && v !== false && v !== 0);
  const { change, make } = lightboxActions(job, index, () => close(false));
  const prompt = plainPrompt(p);
  const box = h("div", { class: `lightbox${job.kind === "remove_background" ? " cutout" : ""}`, role: "dialog", "aria-modal": "true", "aria-label": "Result",
    onclick: (e) => { if (e.target === box) close(); } },
    h("div", { class: "media", onclick: (e) => { if (e.target.classList.contains("media")) close(); } },
      path ? media(path, { controls: true, autoplay: true }) : h("p", {}, job.error || "No output"),
      button("secondary", "Close", { icon: "close", kbd: "esc", cls: "lb-close", title: "Close (esc)", onClick: () => close() }),
      many && h("div", { class: "counter" }, `${index + 1} of ${job.outputs.length} · ← →`),
      many && h("button", { class: "nav-arrow prev", title: "Previous (←)", "aria-label": "Previous", onclick: () => go(-1) }, "‹"),
      many && h("button", { class: "nav-arrow next", title: "Next (→)", "aria-label": "Next", onclick: () => go(1) }, "›")),
    h("aside", {},
      prompt && h("section", {},
        h("div", { class: "lb-head" }, h("span", { class: "lb-label" }, "Prompt"),
          button("quiet", "Copy", { icon: "copy", compact: true, cls: "lb-copy", title: "Copy the prompt",
            onClick: () => navigator.clipboard.writeText(prompt).then(() => toast("Prompt copied"), (e) => toast(e.message, true)) })),
        h("p", { class: "lb-prompt" }, prompt)),
      h("div", { class: "lb-main" },
        onReuse && button("primary", "Reuse settings", { icon: "reuse", cls: "grow", title: "Put this result's prompt and settings back on the left", onClick: () => { close(false); onReuse(job); } }),
        downloadButton(job, { index, cls: "bt bt-secondary bt-icon" }),
        button("secondary", "", { icon: "finder", title: "Show in Finder", onClick: () => api.reveal(job.id).catch((e) => toast(e.message, true)) })),
      h("dl", { class: "lb-details" }, rows.map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, String(v))))),
      change.length > 0 && h("section", {}, h("h3", { class: "lb-label" }, "Change this picture"), h("div", { class: "lb-grid" }, change)),
      make.length > 0 && h("section", {}, h("h3", { class: "lb-label" }, "Make something new"), h("div", { class: "lb-grid" }, make)),
      h("span", { class: "grow" }),
      path && button("danger", "Move to Trash", { icon: "trash", cls: "lb-trash", kbd: "⌘⌫", title: "Move this result to the Trash (you can undo)", onClick: trash })),
  );
  document.body.append(box);
  box.querySelector(".lb-close").focus();
}
