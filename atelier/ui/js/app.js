// Router + the always-visible mini monitor in the sidebar.

import { activeJob, boot, state, subscribe } from "./store.js";
import { gb, h, pct } from "./ui.js";
import { faceswapView } from "./views/faceswap.js";
import { imageView } from "./views/image.js";
import { galleryView, modelsView, monitorView } from "./views/pages.js";
import { settingsView } from "./views/settings.js";
import { videoView } from "./views/video.js";

const VIEWS = { image: imageView, video: videoView, faceswap: faceswapView, gallery: galleryView, models: modelsView, monitor: monitorView, settings: settingsView };
const main = document.getElementById("view");

function route() {
  const name = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : state.settings?.values.start_view || "image";
  main.firstChild?.cleanup?.();
  main.replaceChildren(VIEWS[name]());
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("active", a.dataset.view === name));
}

function miniMonitor() {
  const s = state.system;
  if (!s) return;
  const job = activeJob();
  const row = (label, frac, text) => h("div", { class: "row" }, h("span", {}, label), h("div", { class: "bar" }, h("i", { style: `width:${pct(frac)}` })), h("span", {}, text));
  document.getElementById("mini-monitor").replaceChildren(
    row("GPU", (s.gpu_util ?? 0) / 100, `${s.gpu_util ?? 0}%`),
    row("VRAM", (s.gpu_mem_used ?? 0) / s.gpu_limit, gb(s.gpu_mem_used ?? 0).replace(" GB", "G")),
    row("RAM", s.ram_used / s.ram_total, gb(s.ram_used).replace(" GB", "G")),
    job ? row("Job", job.progress, pct(job.progress)) : h("div", { class: "row" }, h("span", {}, "Idle")),
  );
}

window.addEventListener("hashchange", route);
subscribe((w) => (w === "system" || w === "jobs") && miniMonitor());
boot().then(route);
