// Gallery, Models and Monitor screens.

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

const METRICS = [
  ["GPU", (s) => (s.gpu_util ?? 0) / 100, (s) => `${s.gpu_util ?? 0}<small>%</small>`],
  ["GPU memory", (s) => (s.gpu_mem_used ?? 0) / s.gpu_limit, (s) => `${gb(s.gpu_mem_used ?? 0)}<small> / ${gb(s.gpu_limit)}</small>`],
  ["RAM", (s) => s.ram_used / s.ram_total, (s) => `${gb(s.ram_used)}<small> / ${gb(s.ram_total)}</small>`],
  ["CPU", (s) => s.cpu_percent / 100, (s) => `${Math.round(s.cpu_percent)}<small>%</small>`],
];

export function monitorView() {
  const layout = state.settings?.values.monitor_layout || "graphs";
  const view = layout === "dashboard" ? dashboard() : graphs();
  const seg = h("div", { class: "seg" }, ["graphs", "dashboard"].map((l) =>
    h("button", { class: l === layout ? "on" : "", onclick: () => api.saveSettings({ monitor_layout: l }).then(() => {
      const fresh = monitorView();
      root.cleanup();
      root.replaceWith(fresh);
    }) }, l === "graphs" ? "Graphs" : "Dashboard")));
  const root = h("div", { class: "page" }, h("div", { class: "page-head" }, h("div", {}, h("h1", {}, "Monitor"), view.sub), seg), view.el);
  root.cleanup = view.off;
  return root;
}

const KIND_LABEL = { image: "Image", video: "Video", faceswap: "Face swap", upscale: "Upscale", remove_background: "Remove background", avatar: "Avatar" };
const whole = (bytes) => `${(bytes / 2 ** 30).toFixed(bytes >= 10 * 2 ** 30 ? 0 : 1)} GB`; // "61 GB", "2.4 GB"
// Graphs: the value at the top right, as the design has it ("94% busy", "61 GB of 240 GB")
const GRAPH_VALUES = [
  (s) => `${s.gpu_util ?? 0}%<small> busy</small>`,
  (s) => `${whole(s.gpu_mem_used ?? 0)}<small> of ${whole(s.gpu_limit)}</small>`,
  (s) => `${whole(s.ram_used)}<small> of ${whole(s.ram_total)}</small>`,
  (s) => `${Math.round(s.cpu_percent)}%${state.settings?.parallel?.cpu_cores ? `<small> ${state.settings.parallel.cpu_cores} cores</small>` : ""}`,
];
const WINDOW = 179; // seconds from the oldest to the newest of the server's 180 samples

function graphs() {
  const cards = METRICS.map(([name]) => {
    const value = h("div", { class: "value" });
    const canvas = h("canvas", { role: "img", "aria-label": `${name}, last 3 minutes` });
    const collecting = h("span", { class: "collecting" }, "Collecting · fills in over 3 min");
    return { name, value, canvas, collecting, el: h("div", { class: "card metric" },
      h("div", { class: "metric-head" }, h("p", {}, name), value),
      h("div", { class: "plot" }, canvas, collecting),
      h("div", { class: "axis", "aria-hidden": "true" }, ["−3 min", "−2 min", "−1 min", "now"].map((t) => h("span", {}, t)))) };
  });
  const jobsBody = h("tbody");
  const disk = h("p", { class: "disk" });
  const sub = h("p", { class: "sub graphs-sub" });
  const render = () => {
    const s = state.system;
    const end = state.history.at(-1)?.at ?? Date.now() / 1000;
    // jobs that ran inside the window are shaded on every graph
    const ran = jobsOf().filter((j) => j.started && (j.finished || end) > end - WINDOW);
    const spans = ran.map((j) => [j.started, j.finished || end]);
    const running = ran.find((j) => j.state === "running");
    const modelName = (id) => state.models.find((m) => m.id === id)?.name || id;
    sub.textContent = ["Last 3 minutes, one sample a second",
      running ? `shaded: ${KIND_LABEL[running.kind] || running.kind} job · ${running.stage || pct(running.progress)} (${modelName(running.model)})` : ran.length ? `shaded: ${ran.length === 1 ? "a job" : `${ran.length} jobs`}` : ""].filter(Boolean).join(" · ");
    if (s) {
      // Right after the server starts the history is short: say so instead of looking blank
      const short = !state.history.length || end - state.history[0].at < WINDOW - 10;
      METRICS.forEach(([, frac], i) => {
        cards[i].value.innerHTML = GRAPH_VALUES[i](s);
        cards[i].collecting.hidden = !short;
        spark(cards[i].canvas, state.history, frac, spans);
      });
      disk.textContent = `${brandName()} drive: ${gb(s.disk_free)} free of ${gb(s.disk_total)} · app memory ${gb(s.app_rss)}`;
    }
    const rows = [activeJob(), ...queued(), ...jobsOf().filter((j) => j.finished).slice(0, 12)].filter(Boolean);
    jobsBody.replaceChildren(...rows.map((j) => h("tr", {},
      h("td", {}, j.kind), h("td", {}, j.model), h("td", {}, j.state === "running" ? `${j.stage} · ${pct(j.progress)}` : j.state),
      h("td", {}, duration(j)), h("td", {}, (j.params.prompt || "").slice(0, 60)))));
  };
  const off = subscribe((w) => (w === "system" || w === "jobs") && render());
  render();
  const el = h("div", {},
    h("div", { class: "monitor" }, cards.map((c) => c.el)),
    h("div", { class: "card", style: "margin-top:16px" }, h("h3", {}, "Jobs"), disk,
      h("table", { class: "jobs-table" }, h("thead", {}, h("tr", {}, ["Kind", "Model", "State", "Time", "Prompt"].map((t) => h("th", {}, t)))), jobsBody)));
  return { el, sub, off };
}

// --- dashboard layout ---------------------------------------------------------------------------------

const ENGINE_NAMES = { mlx_image: "Image engine (MLX)", ltx_video: "Video engine (Metal)", facefusion: "Face swap" };
const MEM_COLORS = ["#a78bfa", "#ec4899", "#f5a65b55"];

function gauge(label) {
  const r = 56, c = 2 * Math.PI * r;
  const fill = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 132 132");
  svg.innerHTML = `<defs><linearGradient id="gauge-grad"><stop offset="0" stop-color="#8b5cf6"/><stop offset=".55" stop-color="#ec4899"/><stop offset="1" stop-color="#f5a65b"/></linearGradient></defs><circle class="track" cx="66" cy="66" r="${r}"/>`;
  Object.entries({ class: "fill", cx: 66, cy: 66, r, "stroke-dasharray": c, "stroke-dashoffset": c }).forEach(([k, v]) => fill.setAttribute(k, v));
  svg.append(fill);
  const num = h("div", { class: "num" });
  const el = h("div", { class: "card gauge" }, svg, num, h("div", { class: "label" }, label));
  return { el, set: (frac, html) => { fill.setAttribute("stroke-dashoffset", c * (1 - Math.max(0, Math.min(1, frac)))); num.innerHTML = html; } };
}

function dashboard() {
  const gauges = METRICS.map(([name]) => gauge(name));
  const membar = h("div", { class: "membar" });
  const legend = h("div", { class: "legend" });
  const enginesList = h("div");
  const timeline = h("div", { class: "timeline" });
  const sub = h("p");
  const unload = h("button", { class: "btn", onclick: () => api.unload().then(() => toast("Models unloaded")).catch((e) => toast(e.message, true)) }, "Unload models");

  const render = () => {
    const s = state.system;
    if (!s) return;
    // Inside a ring: whole GB from 100 up, so "104 GB" fits where "104.3 GB" did not.
    METRICS.forEach(([, frac, label], i) => gauges[i].set(frac(s), label(s).replace(/<small>\s*\/\s*/, "<small>of ").replace(/^(\d{3,})\.\d/, "$1")));
    const ours = (s.engines || []).reduce((a, e) => a + (e.memory || 0), 0);
    const gpu = Math.max(s.gpu_mem_used ?? 0, ours);
    const parts = [[`${brandName()} models`, ours], ["Other GPU use (other apps)", gpu - ours], ["Other RAM use", Math.max(0, s.ram_used - gpu)]];
    membar.replaceChildren(...parts.map(([, v], i) => h("span", { style: `width:${(v / s.ram_total) * 100}%;background:${MEM_COLORS[i]}` })));
    legend.replaceChildren(...parts.map(([n, v], i) => h("span", {}, h("i", { style: `background:${MEM_COLORS[i]}` }), `${n} ${gb(v)}`)),
      h("span", {}, h("i", { style: "background:var(--panel-2);border:1px solid var(--border)" }), `Free ${gb(s.ram_total - s.ram_used)}`));
    enginesList.replaceChildren(...(s.engines?.length
      ? s.engines.map((e) => h("div", { class: "engine-row" }, h("span", {}, ENGINE_NAMES[e.name] || e.name), h("span", {}, e.memory != null ? gb(e.memory) : "separate process")))
      : [h("p", { style: "color:var(--muted);margin:8px 0" }, "No model in memory. The first job loads one.")]));
    sub.textContent = `Models: ${s.models_dir} · Data: ${gb(s.disk_free)} free`;
  };

  const renderJobs = () => {
    const jobs = jobsOf().filter((j) => j.started).slice(0, 10);
    if (!jobs.length) return timeline.replaceChildren(h("p", { style: "color:var(--muted)" }, "No jobs yet."));
    // Bars compare durations (the longest recent job fills the lane), so short and long jobs both stay readable.
    const now = Date.now() / 1000;
    const took = (j) => (j.finished || now) - j.started;
    const longest = Math.max(...jobs.map(took), 1);
    timeline.replaceChildren(...jobs.map((j) => {
      const width = (took(j) / longest) * 100;
      return h("div", { class: "row" },
        h("span", {}, j.kind === "faceswap" ? "Face swap" : (j.kind[0].toUpperCase() + j.kind.slice(1)).replace("_", " ")),
        h("div", { class: "lane", title: j.params.prompt || "" }, h("b", { class: j.state === "error" ? "err" : "", style: `left:0;width:${width}%` })),
        h("span", { style: "text-align:right;color:var(--muted)" }, j.state === "running" ? pct(j.progress) : duration(j)));
    }));
  };

  const off = subscribe((w) => {
    if (w === "system") render();
    if (w === "jobs" || w === "system") renderJobs();
  });
  render();
  renderJobs();
  const el = h("div", { class: "dash" },
    gauges.map((g) => g.el),
    h("div", { class: "card wide" }, h("h3", {}, "Unified memory"), membar, legend),
    h("div", { class: "card half" }, h("h3", { style: "justify-content:space-between" }, "Loaded models", unload), enginesList),
    h("div", { class: "card half" }, h("h3", {}, "Recent jobs"), timeline));
  return { el, sub, off };
}

// One graph: the samples by time (newest at the right edge), jobs that ran shaded behind, a gradient line and area.
function spark(canvas, samples, frac, spans = []) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(canvas.clientWidth * dpr), hgt = Math.round(canvas.clientHeight * dpr);
  if (!w || !hgt) return;
  if (canvas.width !== w || canvas.height !== hgt) Object.assign(canvas, { width: w, height: hgt });
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, w, hgt);
  if (!samples.length) return;
  const end = samples.at(-1).at;
  const x = (t) => w * (1 - (end - t) / WINDOW);
  const y = (v) => hgt - 3 * dpr - Math.max(0, Math.min(1, v)) * (hgt - 8 * dpr);
  ctx.fillStyle = getComputedStyle(canvas).getPropertyValue("--text") || "#fff";
  ctx.globalAlpha = 0.06;
  for (const [a, b] of spans) {
    const x0 = Math.max(0, x(a)), x1 = Math.min(w, x(b));
    if (x1 > x0) ctx.fillRect(x0, 0, Math.max(x1 - x0, dpr), hgt);
  }
  ctx.globalAlpha = 1;
  if (samples.length < 2) return;
  const first = x(samples[0].at);
  const line = ctx.createLinearGradient(first, 0, w, 0);
  line.addColorStop(0, "#8b5cf6"); line.addColorStop(0.55, "#ec4899"); line.addColorStop(1, "#f5a65b");
  ctx.beginPath();
  samples.forEach((s, i) => (i ? ctx.lineTo(x(s.at), y(frac(s))) : ctx.moveTo(x(s.at), y(frac(s)))));
  ctx.strokeStyle = line; ctx.lineWidth = 2 * dpr; ctx.lineJoin = "round"; ctx.stroke();
  ctx.lineTo(x(end), hgt); ctx.lineTo(first, hgt); ctx.closePath();
  const area = ctx.createLinearGradient(0, 0, 0, hgt);
  area.addColorStop(0, "rgba(236, 72, 153, .32)"); area.addColorStop(1, "rgba(139, 92, 246, 0)");
  ctx.fillStyle = area; ctx.fill();
}
