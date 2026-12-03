// Small DOM helpers shared by all views. No framework: `h(tag, props, ...children)` builds elements.

import { api, state } from "./store.js";

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

let toastTimer;
export function toast(text, error = false) {
  const el = document.getElementById("toast");
  el.textContent = text;
  el.className = `toast show${error ? " err" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = "toast"), error ? 6000 : 2600);
}

export const gb = (bytes) => `${(bytes / 2 ** 30).toFixed(1)} GB`;
export const pct = (x) => `${Math.round(x * 100)}%`;
export const isVideo = (path) => /\.(mp4|mov|webm|m4v|mkv)$/i.test(path);
export const mediaUrl = (path) => `/outputs/${path.split("/").map(encodeURIComponent).join("/")}`;

const DOWNLOAD_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/></svg>';

// Saves a result where the user picks (Downloads first). In a plain browser (--server) it is a normal download.
export function downloadButton(job, { label = "", cls = "dl", index = 0 } = {}) {
  return h("button", { class: cls, title: "Download", html: DOWNLOAD_ICON + (label ? `<span>${label}</span>` : ""), onclick: async (e) => {
    e.stopPropagation();
    if (!state.settings?.can_save) return h("a", { href: mediaUrl(job.outputs[index]), download: "" }).click();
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
export function deleteButton(job, { index = 0, label = "", cls = "dl del", onDone } = {}) {
  let armed;
  const btn = h("button", { class: cls, title: "Delete from the app and the disk", html: TRASH_ICON + (label ? `<span>${label}</span>` : ""), onclick: async (e) => {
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
export function dropZone({ label, accept = "image/*", hint = "", value = null, onChange }) {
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
  return zone;
}

// Labelled range slider bound to obj[key].
export function slider(label, obj, key, { min, max, step = 1, fmt = (v) => v }) {
  const out = h("output", {}, fmt(obj[key]));
  const input = h("input", { type: "range", min, max, step, value: obj[key] });
  input.oninput = () => { obj[key] = Number(input.value); out.textContent = fmt(obj[key]); };
  return h("div", { class: "field" }, h("label", {}, label, out), input);
}

export function lightbox(job, { onReuse, index = 0 } = {}) {
  const close = () => (box.remove(), document.removeEventListener("keydown", esc));
  const esc = (e) => e.key === "Escape" && close();
  document.addEventListener("keydown", esc);
  const p = job.params;
  const rows = [
    ["Model", job.model], ["Seed", p.seed], ["Size", p.width && `${p.width}×${p.height}`],
    ["Steps", p.steps], ["Time", duration(job)], ["Created", new Date(job.created * 1000).toLocaleString()],
  ].filter(([, v]) => v != null && v !== "");
  const box = h("div", { class: "lightbox", onclick: (e) => { if (e.target === box) close(); } },
    h("div", { class: "media", onclick: (e) => { if (e.target.classList.contains("media")) close(); } },
      job.outputs[index] ? media(job.outputs[index], { controls: true, autoplay: true }) : h("p", {}, job.error || "No output")),
    h("aside", {},
      p.prompt && h("div", { class: "prompt" }, p.prompt),
      h("dl", {}, rows.map(([k, v]) => [h("dt", {}, k), h("dd", {}, String(v))])),
      h("div", { class: "grid2" },
        downloadButton(job, { label: "Download", cls: "btn", index }),
        h("button", { class: "btn", onclick: () => api.reveal(job.id) }, "Show in Finder"),
        onReuse && h("button", { class: "btn", onclick: () => { close(); onReuse(job); } }, "Reuse settings")),
      deleteButton(job, { index, label: "Delete", cls: "btn danger", onDone: close })),
    h("button", { class: "btn close", onclick: close }, "Close  ⎋"),
  );
  document.body.append(box);
}
