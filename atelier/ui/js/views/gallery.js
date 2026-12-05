// Gallery (the ux2 boards 5-*): calm tiles with one ⋯ menu (also on right-click) and a macOS toolbar: kind as a
// segmented control, Favourites as a toggle, the model as a popup that lights up when it filters, search with ⌘F.

import { api, avatarOf, jobsOf, screenOf, state, subscribe, teamOf } from "../store.js";
import { contextMenu, kindLabel, modelName, moreMenu, openMenu } from "../kit.js";
import { downloadButton, h, isVideo, media, toast } from "../ui.js";
import { openCompare } from "./compare.js";
import { openInStudio, plainPrompt, useIn } from "./studio.js";

const svg = (body, fill = false) => `<svg viewBox="0 0 24 24" aria-hidden="true"${fill ? ' class="f"' : ""}>${body}</svg>`;
const I = {
  heart: svg('<path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.1a4.3 4.3 0 0 1 7.5 2.7C19.5 15.4 12 20 12 20z"/>'),
  stack: svg('<rect x="3" y="7" width="13" height="13" rx="2"/><path d="M7 4h11a2 2 0 0 1 2 2v11"/>'),
  play: svg('<path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none"/>'),
  swap: svg('<circle cx="8" cy="9" r="3"/><circle cx="16" cy="15" r="3"/><path d="M14 5h5v5M10 19H5v-5"/>'),
  person: svg('<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1.2-3.6 3.8-5.5 7-5.5s5.8 1.9 7 5.5"/>'),
  edited: svg('<path d="m4 20 11-11M15 4v3M13.5 5.5h3M19 9v3M17.5 10.5h3"/>'),
  extended: svg('<rect x="7" y="7" width="10" height="10" rx="1"/><path d="M3 7V3h4M21 17v4h-4"/>'),
  upscaled: svg('<path d="M4 14v6h6M20 10V4h-6M4 20l6-6M20 4l-6 6"/>'),
  cutout: svg('<path d="M4 4h4M4 4v4M20 4h-4M20 4v4M4 20h4M4 20v-4M20 20h-4M20 20v-4"/><circle cx="12" cy="11" r="3"/>'),
  open: svg('<path d="M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
  look: svg('<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  reuse: svg('<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>'),
  video: svg('<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/>'),
  compare: svg('<rect x="3" y="5" width="8" height="14" rx="1.5"/><rect x="13" y="5" width="8" height="14" rx="1.5"/>'),
  download: svg('<path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/>'),
  finder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  copy: svg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  grid: svg('<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>'),
  search: svg('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>'),
  down: svg('<path d="m7 10 5 5 5-5"/>'),
  check: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  none: svg(""), // keeps a menu's labels in line
};

const KINDS = { "": "All", image: "Images", video: "Videos", faceswap: "Face swaps" };
const SCREENS = { image: "Image", video: "Video", faceswap: "Face Swap", avatars: "Avatars" };

// "0:05", "1:20"
const clock = (seconds) => { const t = Math.round(seconds); return `${(t / 60) | 0}:${String(t % 60).padStart(2, "0")}`; };
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// "Today", "Yesterday", "Tuesday, 2 December" (with the year when it is not this year)
function dayLabel(time) {
  const d = new Date(time * 1000), midnight = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
  const ago = Math.round((midnight(new Date()) - midnight(d)) / 864e5);
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  return `${d.toLocaleDateString("en-GB", { weekday: "long" })}, ${d.toLocaleDateString("en-GB", { day: "numeric", month: "long", ...(d.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) })}`;
}

const finished = (j) => (j.state === "done" || j.state === "cancelled") && j.outputs.length; // stopped early: keeps its images
const videoRun = (j) => isVideo(j.outputs[0] || "");
const noun = (j, n = j.outputs.length) => plural(n, videoRun(j) ? "video" : "image");
const pillEl = (cls, ic, text) => h("span", { class: `g-pill ${cls}` }, ic && h("span", { style: "display:contents", html: ic }), text);

// One icon + a plain word for how a result was made; avatars by name, never a likeness score
function badgeOf(j) {
  const p = j.params, team = teamOf(p);
  if (team.length) return pillEl("", I.person, team.map((id) => avatarOf(id)?.name || "Avatar").join(", "));
  if (j.kind === "faceswap") return pillEl("", I.swap, "Face swap");
  if (j.kind === "upscale") return pillEl("", I.upscaled, `Upscaled ×${p.scale_used || p.scale}`);
  if (j.kind === "remove_background") return pillEl("", I.cutout, "No background");
  if (p.edit_image) return pillEl("", I.edited, "Edited");
  if (p.extend) return pillEl("", I.extended, "Extended");
  return null;
}

// Saves a run (every file of it) the way the Download buttons do: Downloads first in the app, a plain download in a browser.
const download = (j) => downloadButton(j, { index: j.outputs.length > 1 ? null : 0 }).click();

async function trashRun(j) {
  const n = j.outputs.length;
  try {
    const undo = await api.trash(j.id, j.outputs.map((_, i) => i));
    toast(`Moved ${n > 1 ? noun(j) : videoRun(j) ? "the video" : "the image"} to the Trash`, false,
      { label: "Undo", run: () => api.untrash(j.id, undo).catch((e) => toast(e.message, true)) });
  } catch (e) { toast(e.message, true); }
}

const copyPrompt = (j) => navigator.clipboard.writeText(plainPrompt(j.params)).then(() => toast("Prompt copied"), (e) => toast(e.message, true));
const favourite = (j, on = !j.params.favourite) => api.favourite(j.id, on).catch((e) => toast(e.message, true));
const reveal = (j) => api.reveal(j.id).catch((e) => toast(e.message, true));
const handoff = (kind, j) => useIn(kind, j, 0).catch((e) => toast(e.message, true));

// The ⋯ menu of a tile (and its right-click menu): open first, Move to Trash last, red, with Undo
function tileMenu(j, { look } = {}) {
  const n = j.outputs.length, video = videoRun(j);
  return () => [
    { label: "Open", kbd: "↩", icon: I.open, run: () => openInStudio(j, 0) },
    look && { label: "Quick Look", kbd: "Space", icon: I.look, run: look },
    "-",
    { label: "Reuse settings", icon: I.reuse, title: "Open it with its prompt and settings filled in", run: () => openInStudio(j, 0) },
    !video && { label: "Animate in Video", icon: I.video, run: () => handoff("video", j) },
    n > 1 && !video && { label: `Compare the ${n} images`, kbd: "⌘K", icon: I.compare, run: () => openCompare(j) },
    "-",
    { label: j.params.favourite ? "Remove from Favourites" : "Add to Favourites", kbd: "⌘L", icon: I.heart, run: () => favourite(j) },
    { label: "Download", kbd: "⌘S", icon: I.download, run: () => download(j) },
    { label: "Show in Finder", icon: I.finder, run: () => reveal(j) },
    j.params.prompt && { label: "Copy prompt", kbd: "⇧⌘C", icon: I.copy, run: () => copyPrompt(j) },
    "-",
    { label: n > 1 ? `Move ${noun(j)} to Trash` : "Move to Trash", kbd: "⌘⌫", icon: I.trash, danger: true, run: () => trashRun(j) },
  ];
}

export function galleryView() {
  let kind = "", fav = false, query = "", model = "";
  let big = localStorage.getItem("gallery.big") === "1";
  const groups = h("div", { class: "g-days" });

  // ---- toolbar ----
  const seg = h("div", { class: "seg g-seg", role: "group", "aria-label": "Show" }, Object.entries(KINDS).map(([k, label]) =>
    h("button", { type: "button", class: k === kind ? "on" : "", "aria-pressed": String(k === kind), "data-kind": k, onclick: () => setKind(k) }, label)));
  const favBtn = h("button", { type: "button", class: "g-tbtn g-fav", "aria-pressed": "false", onclick: () => { fav = !fav; render(); } },
    h("span", { style: "display:contents", html: I.heart }), "Favourites");
  const modelBtn = h("button", { type: "button", class: "g-tbtn", "aria-haspopup": "menu", "aria-expanded": "false", onclick: () => {
    const used = [...new Set(jobsOf("").filter(finished).map((j) => j.model))];
    openMenu(modelBtn, [{ label: "All models", icon: model ? I.none : I.check, run: () => { model = ""; render(); } }, "-",
      ...used.map((id) => ({ label: modelName(id), icon: id === model ? I.check : I.none, run: () => { model = id; render(); } }))]);
  } });
  const sizeBtn = h("button", { type: "button", class: "g-tbtn g-icon", title: "Larger tiles", "aria-label": "Larger tiles", "aria-pressed": String(big), html: I.grid,
    onclick: () => { big = !big; localStorage.setItem("gallery.big", big ? "1" : "0"); sizeBtn.setAttribute("aria-pressed", String(big)); root.classList.toggle("g-big", big); } });
  const search = h("input", { type: "search", placeholder: "Search prompts", "aria-label": "Search prompts", "aria-keyshortcuts": "Meta+F",
    oninput: () => { query = search.value.trim(); render(); },
    onkeydown: (e) => { if (e.key === "Escape" && search.value) { e.stopPropagation(); search.value = ""; query = ""; render(); } } });
  const searchBox = h("label", { class: "g-search" }, h("span", { style: "display:contents", html: I.search }), search, h("kbd", { "aria-hidden": "true" }, "⌘F"));
  const toolbar = h("div", { class: "g-toolbar" }, seg, favBtn, modelBtn, h("span", { class: "grow" }), sizeBtn, searchBox);
  const setKind = (k) => { kind = k; render(); };
  const syncToolbar = () => {
    seg.querySelectorAll("button").forEach((b) => { b.classList.toggle("on", b.dataset.kind === kind); b.setAttribute("aria-pressed", String(b.dataset.kind === kind)); });
    favBtn.classList.toggle("act", fav);
    favBtn.setAttribute("aria-pressed", String(fav));
    modelBtn.classList.toggle("act", !!model);
    modelBtn.replaceChildren(`Model: ${model ? modelName(model) : "All"}`, h("span", { style: "display:contents", html: I.down }));
    modelBtn.setAttribute("aria-label", `Model: ${model ? modelName(model) : "All models"}`);
  };

  // ---- tiles ----
  const tile = (j) => {
    const n = j.outputs.length, p = j.params, video = videoRun(j), length = p.duration ?? p.seconds;
    const open = () => openInStudio(j, 0);
    const more = moreMenu(tileMenu(j), { compact: true });
    more.classList.add("g-more");
    const el = h("div", { class: `g-tile${j.kind === "remove_background" ? " cutout" : ""}`, tabindex: 0, role: "button", "data-id": j.id,
      "aria-label": [p.prompt || kindLabel(j.kind), n > 1 && noun(j), video && "video", p.favourite && "favourite"].filter(Boolean).join(", "),
      onclick: open, onkeydown: (e) => { if (e.target === el && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); open(); } } },
      video  // the first frame (saved when the video finished; older ones get it on first view), never a black tile
        ? h("img", { src: `/api/jobs/${j.id}/poster`, loading: "lazy", alt: "", onerror: (e) => e.target.replaceWith(media(j.outputs[0])) })
        : media(j.outputs[0]),
      (n > 1 || p.favourite) && h("span", { class: "g-tl" }, n > 1 && pillEl("", I.stack, n), p.favourite && h("span", { class: "g-heart", title: "Favourite", html: I.heart })),
      h("span", { class: "g-bl" }, badgeOf(j)),
      video && h("span", { class: "g-br" }, pillEl("", I.play, length ? clock(length) : "Video")),
      h("span", { class: "g-cap", "aria-hidden": "true" }, h("b", {}, p.prompt || kindLabel(j.kind)), h("small", {}, [modelName(j.model), n > 1 && noun(j)].filter(Boolean).join(" · "))));
    contextMenu(el, more);
    return h("div", { class: "g-cell" }, el, more);
  };

  let shown; // what the grid shows: a running job's progress ticks leave it alone (they rebuilt every tile, videos too)
  const render = () => {
    syncToolbar();
    const done = jobsOf(kind).filter(finished);
    if (model && !jobsOf("").some((j) => finished(j) && j.model === model)) model = "";
    const q = query.toLowerCase();
    const list = done.filter((j) => (!fav || j.params.favourite) && (!model || j.model === model) && (!q || (j.params.prompt || "").toLowerCase().includes(q)));
    const key = [kind, fav, model, q, ...list.map((j) => `${j.id}:${j.outputs.join()}:${!!j.params.favourite}:${j.params.duration}`)].join("|");
    if (key === shown) return;
    shown = key;
    const days = new Map();
    for (const j of list) { const d = dayLabel(j.created); days.set(d, [...(days.get(d) || []), j]); }
    groups.replaceChildren(...(list.length
      ? [...days].map(([day, jobs]) => {
          const files = jobs.reduce((s, j) => s + j.outputs.length, 0);
          return h("section", { class: "g-day", "aria-label": day },
            h("div", { class: "g-dh" }, h("h2", {}, day), h("span", {}, [plural(jobs.length, "run"), files > jobs.length && plural(files, "file")].filter(Boolean).join(" · "))),
            h("div", { class: "g-grid" }, jobs.map(tile)));
        })
      : [h("p", { style: "color:var(--muted)" }, done.length ? "Nothing matches. Try another search, model or filter." : fav ? "No favourites yet. Press the heart on a result to keep it here." : "Nothing here yet.")]));
  };
  const off = subscribe((w) => (w === "jobs" || w === "models" || w === "avatars") && render());
  const keys = (e) => {
    if (e.metaKey && !e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); search.focus(); search.select(); }
  };
  document.addEventListener("keydown", keys);
  const root = h("div", { class: `page g-page${big ? " g-big" : ""}` }, h("h1", {}, "Gallery"), toolbar, groups);
  render();
  root.cleanup = () => { off(); document.removeEventListener("keydown", keys); };
  return root;
}
