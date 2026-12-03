// Gallery, Models and Monitor screens.

import { activeJob, api, jobsOf, queued, state, subscribe } from "../store.js";
import { duration, gb, h, lightbox, media, pct, toast } from "../ui.js";

export function galleryView() {
  let filter = "";
  const grid = h("div", { class: "gallery" });
  const chips = ["", "image", "video", "faceswap"].map((k) =>
    h("button", { class: `chip${k === filter ? " on" : ""}`, onclick: (e) => { filter = k; chips.forEach((c) => c.classList.toggle("on", c === e.currentTarget)); render(); } },
      { "": "All", image: "Images", video: "Videos", faceswap: "Face swaps" }[k]));
  const render = () => {
    const done = jobsOf(filter).filter((j) => j.state === "done" && j.outputs.length);
    grid.replaceChildren(...(done.length
      ? done.map((j) => h("div", { class: "thumb", title: j.params.prompt || "", onclick: () => lightbox(j) },
          media(j.outputs[0]), j.kind !== "image" && h("span", { class: "badge" }, j.kind === "video" ? "Video" : "Face swap")))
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
  const render = () => cards.replaceChildren(...state.models.map((m) => {
    const s = m.status;
    const [cls, label] = STATE_TAG[s.state] || ["", s.state];
    const progress = s.state === "downloading" && s.total ? s.done / s.total : null;
    return h("div", { class: "card" },
      h("h3", {}, m.name, h("span", { class: `tag ${cls}` }, label)),
      h("p", {}, m.description),
      h("div", { class: "meta" }, h("span", { class: "tag" }, m.kind), h("span", {}, `${m.size_gb} GB`), m.repo && h("span", {}, m.repo)),
      progress != null && h("div", { class: "bar" }, h("i", { style: `width:${pct(progress)}` })),
      s.error && h("p", { class: "err-text" }, s.error),
      h("div", { class: "actions" },
        s.state !== "installed" && h("button", { class: "btn", disabled: s.state === "downloading", onclick: () => api.install(m.id).catch((e) => toast(e.message, true)) },
          s.state === "downloading" ? (progress != null ? `Downloading ${pct(progress)}` : "Preparing…") : s.state === "available" ? "Install" : "Retry"),
        m.license_url && h("a", { class: "btn", href: m.license_url, target: "_blank" }, "Licence")));
  }));
  const off = subscribe((w) => w === "models" && render());
  render();
  const root = h("div", { class: "page" },
    h("div", { class: "page-head" }, h("div", {}, h("h1", {}, "Models"), h("p", { class: "sub", style: "margin:6px 0 0" }, `Stored in ${state.system?.home || "the Atelier folder"}. Everything runs offline once installed.`))),
    cards);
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
      disk.textContent = `Atelier drive: ${gb(s.disk_free)} free of ${gb(s.disk_total)} · app memory ${gb(s.app_rss)}`;
    }
    const rows = [activeJob(), ...queued(), ...jobsOf().filter((j) => j.finished).slice(0, 12)].filter(Boolean);
    jobsBody.replaceChildren(...rows.map((j) => h("tr", {},
      h("td", {}, j.kind), h("td", {}, j.model), h("td", {}, j.state === "running" ? `${j.stage} · ${pct(j.progress)}` : j.state),
      h("td", {}, duration(j)), h("td", {}, (j.params.prompt || "").slice(0, 60)))));
  };
  const off = subscribe((w) => (w === "system" || w === "jobs") && render());
  render();
  const root = h("div", { class: "page" },
    h("div", { class: "page-head" }, h("div", {}, h("h1", {}, "Monitor"), disk)),
    h("div", { class: "monitor" }, cards.map((c) => c.el)),
    h("div", { class: "card", style: "margin-top:16px" }, h("h3", {}, "Jobs"),
      h("table", { class: "jobs-table" }, h("thead", {}, h("tr", {}, ["Kind", "Model", "State", "Time", "Prompt"].map((t) => h("th", {}, t)))), jobsBody)));
  root.cleanup = off;
  return root;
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
