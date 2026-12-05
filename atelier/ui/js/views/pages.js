// Gallery and Models screens (Monitor: monitor.js).

import { activeJob, api, brandName, jobsOf, queued, state, subscribe } from "../store.js";
import { deleteButton, downloadButton, duration, gb, h, isVideo, media, pct, toast } from "../ui.js";
import { openCompare } from "./compare.js";
import { badge, openInStudio } from "./studio.js";

const GALLERY_CHIPS = { "": "All", image: "Images", video: "Videos", faceswap: "Face swaps", fav: "Favourites" };
const PLAY_ICON = '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/></svg>';
const HEART_ICON = '<svg viewBox="0 0 24 24"><path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.1a4.3 4.3 0 0 1 7.5 2.7C19.5 15.4 12 20 12 20z"/></svg>';
const SEARCH_ICON = '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/></svg>';

// "0:05", "1:20"
const clock = (seconds) => { const t = Math.round(seconds); return `${(t / 60) | 0}:${String(t % 60).padStart(2, "0")}`; };

// "Today", "Yesterday", "Tuesday, 2 December" (with the year when it is not this year)
function dayLabel(time) {
  const d = new Date(time * 1000), midnight = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
  const ago = Math.round((midnight(new Date()) - midnight(d)) / 864e5);
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  return `${d.toLocaleDateString("en-GB", { weekday: "long" })}, ${d.toLocaleDateString("en-GB", { day: "numeric", month: "long", ...(d.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) })}`;
}

export function galleryView() {
  let filter = "", query = "", model = "";
  const groups = h("div", { class: "gallery-days" });
  const chips = Object.entries(GALLERY_CHIPS).map(([k, label]) =>
    h("button", { class: `chip${k === filter ? " on" : ""}`, "aria-pressed": String(k === filter), onclick: (e) => {
      filter = k;
      chips.forEach((c) => { c.classList.toggle("on", c === e.currentTarget); c.setAttribute("aria-pressed", String(c === e.currentTarget)); });
      render();
    } }, label));
  const search = h("input", { type: "search", placeholder: "Search prompts", "aria-label": "Search prompts", oninput: () => { query = search.value.trim().toLowerCase(); render(); } });
  const models = h("select", { class: "gallery-model", "aria-label": "Filter by model", onchange: () => { model = models.value; render(); } });
  const finished = (j) => (j.state === "done" || j.state === "cancelled") && j.outputs.length; // stopped early: keeps its images
  const tile = (j) => {  // one tile per run; a run of several images is a stack that opens as a carousel
    const n = j.outputs.length, all = n > 1 ? null : 0, p = j.params;
    const video = isVideo(j.outputs[0]), length = p.duration ?? p.seconds;
    const open = () => openInStudio(j, 0);
    const fav = h("button", { class: `fav${p.favourite ? " on" : ""}`, title: p.favourite ? "Remove from Favourites" : "Add to Favourites", "aria-pressed": String(!!p.favourite), html: HEART_ICON,
      onclick: (e) => { e.stopPropagation(); api.favourite(j.id, !p.favourite).catch((err) => toast(err.message, true)); } });
    return h("div", { class: `thumb${n > 1 ? " stack" : ""}${j.kind === "remove_background" ? " cutout" : ""}`, title: p.prompt || "", tabindex: 0, role: "button",
      "aria-label": `${p.prompt || GALLERY_CHIPS[j.kind] || j.kind}${video ? ", video" : ""}`, onclick: open, onkeydown: (e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); open(); } } },
      video  // the first frame (saved when the video finished; older ones get it on first view), never a black tile
        ? h("img", { src: `/api/jobs/${j.id}/poster`, loading: "lazy", alt: "", onerror: (e) => e.target.replaceWith(media(j.outputs[0])) })
        : media(j.outputs[0]),
      video && h("span", { class: "play", html: PLAY_ICON }),
      video && length && h("span", { class: "len" }, clock(length)),
      p.avatar || p.avatars || p.edit_image || p.extend ? badge(j) : j.kind !== "image" && j.kind !== "video" && h("span", { class: "badge" }, { faceswap: "Face swap", avatar: "Avatar references", upscale: `Upscaled ×${p.scale_used || p.scale}`, remove_background: "Background removed" }[j.kind]),
      n > 1 && (video ? h("span", { class: "count" }, n)
        : h("button", { class: "count compare-btn", title: "Compare this run's images side by side", onclick: (e) => { e.stopPropagation(); openCompare(j); } }, `${n} · Compare`)),
      fav, downloadButton(j, { index: all }), deleteButton(j, { index: all, title: n > 1 ? `Delete all ${n} images from the app and the disk` : undefined }));
  };
  let shown; // what the grid shows: a running job's progress ticks leave it alone (they rebuilt every tile, videos too)
  const render = () => {
    const done = jobsOf(filter === "fav" ? "" : filter).filter(finished);
    // the model menu lists the models that made something, by name
    const used = [...new Set(done.map((j) => j.model))];
    const names = Object.fromEntries(state.models.map((m) => [m.id, m.name]));
    if (models.dataset.used !== used.join()) {
      models.dataset.used = used.join();
      if (model && !used.includes(model)) model = "";
      models.replaceChildren(h("option", { value: "" }, "All models"), ...used.map((id) => h("option", { value: id, selected: id === model }, names[id] || id)));
    }
    const list = done.filter((j) => (filter !== "fav" || j.params.favourite) && (!model || j.model === model) && (!query || (j.params.prompt || "").toLowerCase().includes(query)));
    const key = [filter, model, query, ...list.map((j) => `${j.id}:${j.outputs.join()}:${!!j.params.favourite}:${j.params.duration}`)].join("|");
    if (key === shown) return;
    shown = key;
    const days = new Map();
    for (const j of list) { const d = dayLabel(j.created); days.set(d, [...(days.get(d) || []), j]); }
    groups.replaceChildren(...(list.length
      ? [...days].map(([day, jobs]) => h("section", { class: "gallery-day", "aria-label": day },
          h("div", { class: "day-head" }, h("h2", {}, day), h("span", {}, `${jobs.length} ${jobs.length === 1 ? "item" : "items"}`)),
          h("div", { class: "gallery" }, jobs.map(tile))))
      : [h("p", { style: "color:var(--muted)" }, done.length ? "Nothing matches. Try another search, model or filter." : filter === "fav" ? "No favourites yet. Press the heart on a result to keep it here." : "Nothing here yet.")]));
  };
  const off = subscribe((w) => (w === "jobs" || w === "models") && render());
  render();
  const root = h("div", { class: "page" },
    h("div", { class: "page-head gallery-head" }, h("h1", {}, "Gallery"),
      h("div", { class: "gallery-tools" }, h("label", { class: "search" }, h("span", { html: SEARCH_ICON }), search), models)),
    h("div", { class: "chips gallery-chips" }, chips), groups);
  root.cleanup = off;
  return root;
}

const STATE_TAG = { installed: ["ok", "Installed"], downloading: ["warn", "Downloading"], gated: ["err", "Needs access"], error: ["err", "Failed"], available: ["", "Not installed"] };

export function modelsView() {
  const cards = h("div", { class: "cards" });
  const news = h("div");
  const render = () => cards.replaceChildren(...state.models.map((m) => {
    const s = m.status;
    const [cls, label] = STATE_TAG[s.state] || ["", s.state];
    const progress = s.state === "downloading" && s.total ? s.done / s.total : null;
    const update = s.state === "installed" && m.update;
    return h("div", { class: "card" },
      h("h3", {}, m.name, h("span", { class: `tag ${cls}` }, label), update && h("span", { class: "tag warn" }, "Update")),
      h("p", {}, m.description),
      h("div", { class: "meta" }, h("span", { class: "tag" }, m.kind.replace("_", " ")), h("span", {}, `${m.size_gb} GB`), m.repo && h("span", {}, m.repo)),
      update && h("p", { style: "font-size:12.5px" }, "The publisher updated these weights. ", h("a", { href: update.url, target: "_blank" }, "What changed")),
      progress != null && h("div", { class: "bar" }, h("i", { style: `width:${pct(progress)}` })),
      s.state === "downloading" && s.stage && h("p", { style: "font-size:12.5px" }, s.stage),
      s.error && h("p", { class: "err-text" }, s.error),
      h("div", { class: "actions" },
        (s.state !== "installed" || update) && h("button", { class: "btn", disabled: s.state === "downloading", onclick: () => api.install(m.id).catch((e) => toast(e.message, true)) },
          s.state === "downloading" ? (progress != null ? `Downloading ${pct(progress)}` : "Preparing…")
            : update ? "Update" : s.state === "available" ? "Install" : "Retry"),
        m.license_url && h("a", { class: "btn", href: m.license_url, target: "_blank" }, "Licence")));
  }));
  const renderNews = () => {
    const items = state.updates?.models?.new || [];
    news.replaceChildren(items.length ? h("div", { class: "card", style: "margin-top:18px" },
      h("h3", {}, "New from publishers"),
      h("p", {}, `These came out after this version of ${brandName()}. They need engine support before they can run here; an app update will add them.`),
      ...items.map((n) => h("div", { class: "engine-row" }, h("a", { href: n.url, target: "_blank" }, n.repo), h("span", {}, n.version || (n.created || "").slice(0, 10))))) : "");
  };
  const off = subscribe((w) => { if (w === "models") render(); if (w === "updates") renderNews(); });
  render();
  renderNews();
  const root = h("div", { class: "page" },
    h("div", { class: "page-head" }, h("div", {}, h("h1", {}, "Models"), h("p", { class: "sub", style: "margin:6px 0 0" }, `Stored in ${state.system?.models_dir || "the models folder"}. Everything runs offline once installed.`)),
      h("button", { class: "btn", onclick: (e) => { e.target.textContent = "Checking…"; api.checkUpdates().finally(() => (e.target.textContent = "Check for updates")); } }, "Check for updates")),
    cards, news);
  root.cleanup = off;
  return root;
}
