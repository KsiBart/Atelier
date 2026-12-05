// Gallery (the ux2 boards 5-*): calm tiles with one ⋯ menu (also on right-click) and a macOS toolbar: kind as a
// segmented control, Favourites as a toggle, the model as a popup that lights up when it filters, search with ⌘F.

import { api, avatarOf, jobsOf, screenOf, state, subscribe, teamOf } from "../store.js";
import { button, contextMenu, kindLabel, modelName, moreMenu, openMenu, rovingFocus } from "../kit.js";
import { downloadButton, h, isVideo, lightbox, media, mediaUrl, toast } from "../ui.js";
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
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5h.01"/>'),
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
const handoff = (kind, j, index = 0) => useIn(kind, j, index).catch((e) => toast(e.message, true));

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
  let big = localStorage.getItem("gallery.big") === "1", info = localStorage.getItem("gallery.info") === "1";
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
  const setKind = (k) => { kind = k; render(); };
  const syncToolbar = () => {
    seg.querySelectorAll("button").forEach((b) => { b.classList.toggle("on", b.dataset.kind === kind); b.setAttribute("aria-pressed", String(b.dataset.kind === kind)); });
    favBtn.classList.toggle("act", fav);
    favBtn.setAttribute("aria-pressed", String(fav));
    modelBtn.classList.toggle("act", !!model);
    modelBtn.replaceChildren(`Model: ${model ? modelName(model) : "All"}`, h("span", { style: "display:contents", html: I.down }));
    modelBtn.setAttribute("aria-label", `Model: ${model ? modelName(model) : "All models"}`);
  };

  // ---- selection: click selects, double-click or ↩ opens, Space is Quick Look, arrows move (one tab stop) ----
  let current = null, at = 0; // the selected run, and which of its files Info shows
  let pointer = false;        // a focus that came from a click: the click selects
  const tiles = () => [...groups.querySelectorAll(".g-tile[data-id]")];
  const tileOf = (id) => groups.querySelector(`.g-tile[data-id="${id}"]`);
  const syncSel = () => tiles().forEach((t) => { const on = t.dataset.id === current; t.classList.toggle("sel", on); t.setAttribute("aria-selected", String(on)); });
  const select = (id) => { if (current !== id) at = 0; current = id; syncSel(); renderInfo(); };
  const look = (j, index = 0) => lightbox(j, { index, onReuse: (x) => openInStudio(x, 0) });
  groups.addEventListener("pointerdown", () => { pointer = true; setTimeout(() => (pointer = false)); });
  groups.addEventListener("focusin", (e) => { const id = e.target.dataset?.id; if (id && !pointer && e.target.matches(".g-tile")) select(id); });

  // ---- tiles ----
  const tile = (j) => {
    const n = j.outputs.length, p = j.params, video = videoRun(j), length = p.duration ?? p.seconds;
    const more = moreMenu(tileMenu(j, { look: () => look(j) }), { compact: true });
    more.classList.add("g-more");
    more.tabIndex = -1; // the grid is one tab stop: ⇧F10 or the context-menu key opens this menu from the keyboard
    const el = h("div", { class: `g-tile${j.kind === "remove_background" ? " cutout" : ""}${current === j.id ? " sel" : ""}`, role: "option", "aria-selected": String(current === j.id), "data-id": j.id,
      "aria-label": [p.prompt || kindLabel(j.kind), n > 1 && noun(j), video && "video", p.favourite && "favourite"].filter(Boolean).join(", "),
      onclick: () => select(j.id), ondblclick: () => openInStudio(j, 0),
      oncontextmenu: () => select(j.id),
      onkeydown: (e) => {
        if (e.target !== el) return;
        if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); openInStudio(j, 0); }
        else if (e.key === " ") { e.preventDefault(); e.stopPropagation(); look(j); }
        else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); const r = el.getBoundingClientRect(); more.openAt(r.left + 12, r.top + 36); }
      } },
      video  // the first frame (saved when the video finished; older ones get it on first view), never a black tile
        ? h("img", { src: `/api/jobs/${j.id}/poster`, loading: "lazy", alt: "", onerror: (e) => e.target.replaceWith(media(j.outputs[0])) })
        : media(j.outputs[0]),
      (n > 1 || p.favourite) && h("span", { class: "g-tl" }, n > 1 && pillEl("", I.stack, n), p.favourite && h("span", { class: "g-heart", title: "Favourite", html: I.heart })),
      h("span", { class: "g-bl" }, badgeOf(j)),
      video && h("span", { class: "g-br" }, pillEl("", I.play, length ? clock(length) : "Video")),
      h("span", { class: "g-cap", "aria-hidden": "true" }, h("b", {}, p.prompt || kindLabel(j.kind)), h("small", {}, [modelName(j.model), n > 1 && noun(j)].filter(Boolean).join(" · "))));
    contextMenu(el, more);
    return h("div", { class: "g-cell", role: "none" }, el, more);
  };

  // ---- Info (⌘I): the prompt, settings and file, and what you can do with this run, all in words ----
  const pane = h("aside", { class: "g-info", "aria-label": "Info" });
  const infoBtn = h("button", { type: "button", class: "g-tbtn g-icon", title: "Info (⌘I)", "aria-label": "Info", "aria-keyshortcuts": "Meta+I", html: I.info, onclick: () => toggleInfo() });
  const toggleInfo = (on = !info) => {
    info = on;
    localStorage.setItem("gallery.info", info ? "1" : "0");
    root.classList.toggle("g-info-on", info);
    infoBtn.setAttribute("aria-pressed", String(info));
    paneKey = null;
    renderInfo();
  };
  let paneKey = null;
  const renderInfo = () => {
    const j = state.jobs.get(current);
    const key = info && j && finished(j) ? `${j.id}:${at}:${j.outputs.join()}:${!!j.params.favourite}:${j.params.duration}` : String(info);
    if (key === paneKey) return;
    paneKey = key;
    if (!info) return pane.replaceChildren();
    const head = h("div", { class: "g-info-head" }, h("h2", {}, "Info"), h("kbd", { class: "g-k", "aria-hidden": "true" }, "⌘I"));
    if (!j || !finished(j)) return pane.replaceChildren(head, h("p", { class: "g-info-none" }, "Select a picture or video to see its prompt, settings and files."));
    const n = j.outputs.length, i = Math.min(at, n - 1), p = j.params, out = j.outputs[i], video = isVideo(out);
    const screen = screenOf(j.kind), length = p.duration ?? p.seconds, team = teamOf(p);
    const made = new Date(j.created * 1000);
    const files = h("dd", {}, `${n} ${(out.split(".").pop() || "").toUpperCase()}`);
    fileSizes(j).then((bytes) => { if (bytes) files.textContent = `${n} ${(out.split(".").pop() || "").toUpperCase()} · ${size(bytes)}`; });
    const row = (label, value) => value != null && value !== "" && value !== false && [h("dt", {}, label), h("dd", {}, value)];
    const link = (label, ic, run, kbd, danger) => h("button", { type: "button", class: `g-row${danger ? " danger" : ""}`, onclick: run },
      h("span", { style: "display:contents", html: ic }), h("span", {}, label), kbd && h("kbd", { class: "g-k" }, kbd));
    pane.replaceChildren(head,
      h("div", { class: "g-pv-wrap" },
        h("button", { type: "button", class: `g-pv${j.kind === "remove_background" ? " cutout" : ""}`, title: "Quick Look (Space)", "aria-label": "Quick Look", onclick: () => look(j, i) },
          video ? h("img", { src: `/api/jobs/${j.id}/poster?index=${i}`, alt: "" }) : media(out),
          n > 1 && pillEl("g-of", null, `${i + 1} of ${n}`)),
        n > 1 && h("div", { class: "g-dots" }, j.outputs.map((_, k) => h("button", { type: "button", "aria-label": `${video ? "Video" : "Image"} ${k + 1} of ${n}`, "aria-current": k === i ? "true" : null,
          onclick: () => { at = k; renderInfo(); pane.querySelectorAll(".g-dots button")[k]?.focus(); } }, h("i"))))),
      p.prompt && h("div", { class: "g-prompt" }, h("div", { class: "g-ptitle" }, h("span", {}, "Prompt"), h("button", { type: "button", class: "g-link", onclick: () => copyPrompt(j) }, "Copy")), h("p", {}, plainPrompt(p))),
      h("dl", { class: "g-meta" },
        row("Model", modelName(j.model)),
        row("People", team.length > 0 && team.map((id) => avatarOf(id)?.name || "Avatar").join(", ")),
        row("Size", p.width && p.height && `${p.width} × ${p.height}${n > 1 ? ` · ${noun(j)}` : ""}`),
        row(p.steps ? "Seed · steps" : "Seed", p.seed != null && p.seed !== "" && [p.seed, p.steps].filter((x) => x != null).join(" · ")),
        row("Length", video && length && clock(length)),
        row("Made", `${dayLabel(j.created)}, ${made.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}${j.started && j.finished ? ` · ${clock(j.finished - j.started)}` : ""}`),
        [h("dt", {}, "Files"), files]),
      h("div", { class: "g-acts" },
        button("primary", `Open in ${SCREENS[screen] || kindLabel(j.kind)}`, { icon: I.open, onClick: () => openInStudio(j, i) }),
        !video ? button("secondary", "Animate in Video", { icon: I.video, onClick: () => handoff("video", j, i) })
          : state.features?.face_swap !== false && screen !== "faceswap" && button("secondary", "Use in Face Swap", { icon: I.swap, onClick: () => handoff("faceswap", j, i) })),
      h("div", { class: "g-rows" },
        n > 1 && !video && link(`Compare the ${n} images`, I.compare, () => openCompare(j), "⌘K"),
        link("Reuse settings", I.reuse, () => openInStudio(j, 0)),
        link("Download", I.download, () => download(j), "⌘S"),
        link("Show in Finder", I.finder, () => reveal(j)),
        link(n > 1 ? `Move ${noun(j)} to Trash` : "Move to Trash", I.trash, () => trashRun(j), "⌘⌫", true)));
  };

  let shown; // what the grid shows: a running job's progress ticks leave it alone (they rebuilt every tile, videos too)
  const render = () => {
    syncToolbar();
    const done = jobsOf(kind).filter(finished);
    if (model && !jobsOf("").some((j) => finished(j) && j.model === model)) model = "";
    const q = query.toLowerCase();
    const list = done.filter((j) => (!fav || j.params.favourite) && (!model || j.model === model) && (!q || (j.params.prompt || "").toLowerCase().includes(q)));
    renderInfo();
    const key = [kind, fav, model, q, ...list.map((j) => `${j.id}:${j.outputs.join()}:${!!j.params.favourite}:${j.params.duration}`)].join("|");
    if (key === shown) return;
    shown = key;
    const focused = groups.contains(document.activeElement) && document.activeElement.dataset.id;
    const days = new Map();
    for (const j of list) { const d = dayLabel(j.created); days.set(d, [...(days.get(d) || []), j]); }
    groups.replaceChildren(...(list.length
      ? [...days].map(([day, jobs]) => {
          const files = jobs.reduce((s, j) => s + j.outputs.length, 0);
          return h("section", { class: "g-day", "aria-labelledby": `g-day-${jobs[0].id}` },
            h("div", { class: "g-dh" }, h("h2", { id: `g-day-${jobs[0].id}` }, day), h("span", {}, [plural(jobs.length, "run"), files > jobs.length && plural(files, "file")].filter(Boolean).join(" · "))),
            h("div", { class: "g-grid", role: "listbox", "aria-labelledby": `g-day-${jobs[0].id}` }, jobs.map(tile)));
        })
      : [h("p", { style: "color:var(--muted)" }, done.length ? "Nothing matches. Try another search, model or filter." : fav ? "No favourites yet. Press the heart on a result to keep it here." : "Nothing here yet.")]));
    rovingFocus(groups, ".g-tile");
    const back = (focused && tileOf(focused)) || null;
    if (back) { tiles().forEach((t) => (t.tabIndex = t === back ? 0 : -1)); back.focus({ preventScroll: true }); }
  };
  const off = subscribe((w) => (w === "jobs" || w === "models" || w === "avatars") && render());
  const keys = (e) => {
    const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
    const box = document.querySelector(".lightbox");
    if (box) { if (e.key === " " && !e.target.closest?.("input, textarea")) { e.preventDefault(); box.querySelector(".close")?.click(); tileOf(current)?.focus(); } return; }
    if (document.querySelector(".compare, dialog[open], .menu")) return;
    if (mod && !e.shiftKey && k === "f") { e.preventDefault(); search.focus(); search.select(); return; }
    if (e.target.closest?.("input, textarea, select")) return;
    if (mod && !e.shiftKey && k === "i") { e.preventDefault(); toggleInfo(); return; }
    const j = state.jobs.get(current);
    if (!mod || !j || !finished(j)) return;
    const act = { l: () => favourite(j), s: () => download(j), backspace: () => trashRun(j),
      k: () => j.outputs.length > 1 && !videoRun(j) && openCompare(j), c: () => e.shiftKey && j.params.prompt && copyPrompt(j) }[k];
    if (act && (k === "c") === e.shiftKey) { e.preventDefault(); act(); }
  };
  document.addEventListener("keydown", keys);
  const toolbar = h("div", { class: "g-toolbar" }, seg, favBtn, modelBtn, h("span", { class: "grow" }), infoBtn, sizeBtn, searchBox);
  const page = h("div", { class: "page g-page" }, h("h1", {}, "Gallery"), toolbar, groups);
  const root = h("div", { class: `g-split${big ? " g-big" : ""}${info ? " g-info-on" : ""}` }, page, pane);
  infoBtn.setAttribute("aria-pressed", String(info));
  render();
  root.cleanup = () => { off(); document.removeEventListener("keydown", keys); };
  return root;
}

// Bytes of a run's files, from the file server (HEAD), once per file
const sizes = new Map();
const fileSizes = (j) => Promise.all(j.outputs.map((o) => sizes.get(o) ?? sizes.set(o, fetch(mediaUrl(o), { method: "HEAD" })
  .then((r) => Number(r.headers.get("content-length")) || 0).catch(() => 0)).get(o))).then((all) => all.reduce((a, b) => a + b, 0));
const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
