// Gallery, Models and Monitor screens.

import { activeJob, api, brandName, jobsOf, queued, state, subscribe } from "../store.js";
import { deleteButton, downloadButton, duration, gb, h, media, pct, toast } from "../ui.js";
import { badge, openInStudio } from "./studio.js";

export function galleryView() {
  let filter = "";
  const grid = h("div", { class: "gallery" });
  const chips = ["", "image", "video", "faceswap"].map((k) =>
    h("button", { class: `chip${k === filter ? " on" : ""}`, onclick: (e) => { filter = k; chips.forEach((c) => c.classList.toggle("on", c === e.currentTarget)); render(); } },
      { "": "All", image: "Images", video: "Videos", faceswap: "Face swaps" }[k]));
  let shown; // what the grid shows: a running job's progress ticks leave it alone (they rebuilt every tile, videos too)
  const render = () => {
    const done = jobsOf(filter).filter((j) => (j.state === "done" || j.state === "cancelled") && j.outputs.length); // stopped early: keeps its images
    const key = done.map((j) => j.outputs.join()).join("|");
    if (key === shown) return;
    shown = key;
    grid.replaceChildren(...(done.length
      ? done.map((j) => {  // one tile per run; a run of several images is a stack that opens as a carousel
          const n = j.outputs.length, all = n > 1 ? null : 0;
          return h("div", { class: `thumb${n > 1 ? " stack" : ""}${j.kind === "remove_background" ? " cutout" : ""}`, title: j.params.prompt || "", onclick: () => openInStudio(j, 0) },
            media(j.outputs[0]), j.params.avatar || j.params.avatars || j.params.edit_image || j.params.extend ? badge(j) : j.kind !== "image" && h("span", { class: "badge" }, { video: "Video", faceswap: "Face swap", avatar: "Avatar references", upscale: `Upscaled ×${j.params.scale_used || j.params.scale}`, remove_background: "Background removed" }[j.kind]),
            n > 1 && h("span", { class: "count" }, n),
            downloadButton(j, { index: all }), deleteButton(j, { index: all, title: n > 1 ? `Delete all ${n} images from the app and the disk` : undefined }));
        })
      : [h("p", { style: "color:var(--muted)" }, "Nothing here yet.")]));
  };
  const off = subscribe((w) => w === "jobs" && render());
  render();
  const root = h("div", { class: "page" }, h("div", { class: "page-head" }, h("h1", {}, "Gallery"), h("div", { class: "chips" }, chips)), grid);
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

function graphs() {
  const cards = METRICS.map(([name]) => {
    const value = h("div", { class: "value" });
    const canvas = h("canvas", { width: 600, height: 180 });
    return { name, value, canvas, el: h("div", { class: "card metric" }, h("p", {}, name), value, canvas) };
  });
  const jobsBody = h("tbody");
  const disk = h("p");
  const render = () => {
    const s = state.system;
    if (s) {
      METRICS.forEach(([, frac, label], i) => {
        cards[i].value.innerHTML = label(s);
        spark(cards[i].canvas, state.history.map(frac));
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
    h("div", { class: "card", style: "margin-top:16px" }, h("h3", {}, "Jobs"),
      h("table", { class: "jobs-table" }, h("thead", {}, h("tr", {}, ["Kind", "Model", "State", "Time", "Prompt"].map((t) => h("th", {}, t)))), jobsBody)));
  return { el, sub: disk, off };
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

function spark(canvas, values) {
  const ctx = canvas.getContext("2d");
  const { width: w, height: hgt } = canvas;
  ctx.clearRect(0, 0, w, hgt);
  if (values.length < 2) return;
  const x = (i) => (i / 179) * w;
  const y = (v) => hgt - 6 - Math.max(0, Math.min(1, v)) * (hgt - 12);
  const off = 180 - values.length;
  const grad = ctx.createLinearGradient(x(off), 0, w, 0);
  grad.addColorStop(0, "#8b5cf6"); grad.addColorStop(0.55, "#ec4899"); grad.addColorStop(1, "#f5a65b");
  ctx.beginPath();
  values.forEach((v, i) => (i ? ctx.lineTo(x(i + off), y(v)) : ctx.moveTo(x(i + off), y(v))));
  ctx.strokeStyle = grad; ctx.lineWidth = 3; ctx.stroke();
  ctx.lineTo(x(179), hgt); ctx.lineTo(x(off), hgt); ctx.closePath();
  ctx.globalAlpha = 0.12; ctx.fillStyle = grad; ctx.fill(); ctx.globalAlpha = 1;
}
