// Router + the always-visible mini monitor in the sidebar.

import { api, boot, brandName, jobsOf, screenOf, state, subscribe } from "./store.js";
import { duration, h, pct, toast } from "./ui.js";
import { avatarsView } from "./views/avatars.js";
import { faceswapView } from "./views/faceswap.js";
import { imageView } from "./views/image.js";
import { galleryView, modelsView, monitorView } from "./views/pages.js";
import { settingsView } from "./views/settings.js";
import { videoView } from "./views/video.js";

const VIEWS = { avatars: avatarsView, image: imageView, video: videoView, faceswap: faceswapView, gallery: galleryView, models: modelsView, monitor: monitorView, settings: settingsView };
const main = document.getElementById("view");

const KINDS = { image: "Image", video: "Video", faceswap: "Face swap", avatars: "Avatar" };
const label = (kind) => ({ upscale: "Upscale", remove_background: "Remove background" })[kind] || KINDS[kind] || kind;
const unseen = new Map(); // kind -> "done" | "error": finished while you were on another screen
let current;

function route() {
  const name = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : state.settings?.values.start_view || "image";
  current = name;
  if (["avatars", "image", "video"].includes(name)) api.avatars().catch(() => {}); // made on another device meanwhile
  unseen.delete(name);
  activity();
  main.firstChild?.cleanup?.();
  main.replaceChildren(VIEWS[name]());
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("active", a.dataset.view === name));
}

// Spinner on Image / Video / Face Swap while that screen has work running or waiting; a dot when a job finished
// (red if it failed) while you were elsewhere, until you open that screen.
function activity() {
  for (const kind of Object.keys(KINDS)) {
    const a = document.querySelector(`nav a[data-view="${kind}"]`);
    const busy = jobsOf(kind).filter((j) => j.state === "running" || j.state === "queued").length;
    a.classList.toggle("busy", busy > 0);
    a.classList.toggle("done-new", !busy && unseen.get(kind) === "done");
    a.classList.toggle("err-new", !busy && unseen.get(kind) === "error");
    a.title = busy ? `${busy} working` : unseen.has(kind) ? (unseen.get(kind) === "error" ? "A job failed" : "New result") : "";
  }
}

function onFinished(job) {
  const screen = screenOf(job.kind);
  if (screen === current || !(screen in KINDS)) return;
  if (job.state === "error") unseen.set(screen, "error");
  else if (job.state === "done" || job.outputs.length) unseen.set(screen, "done");
  else return;
  const what = label(job.kind);
  toast(job.state === "error" ? `${what} failed` : `${what} ready`, job.state === "error");
}

const short = (bytes) => `${(bytes / 2 ** 30).toFixed(bytes >= 100 * 2 ** 30 ? 0 : 1)}`;

function left(job) {
  if (!job.started || job.progress < 0.05) return "";
  const spent = Date.now() / 1000 - job.started;
  const rest = spent * (1 - job.progress) / job.progress;
  return rest < 60 ? ` · ~${Math.max(1, rest | 0)}s left` : ` · ~${Math.round(rest / 60)}m left`;
}

// Sidebar: the machine at a glance, then what is running and what waits. Click a job to open its screen.
function miniMonitor() {
  const s = state.system;
  if (!s) return;
  const jobs = jobsOf();
  const running = jobs.filter((j) => j.state === "running").reverse();
  const waiting = jobs.filter((j) => j.state === "queued").reverse();
  const meter = (label, frac, text) => h("div", { class: "row" }, h("span", {}, label), h("div", { class: "bar" }, h("i", { style: `width:${pct(Math.min(1, frac))}` })), h("span", {}, text));
  const busy = running.length + waiting.length;
  document.getElementById("mini-monitor").replaceChildren(...[
    h("a", { class: "mm-head", href: "#monitor", title: "Open Monitor" },
      h("i", { class: `dot${running.length ? " on" : ""}` }), running.length ? `Working${busy > 1 ? ` · ${busy} jobs` : ""}` : "Idle", h("span", {}, "›")),
    meter("GPU", (s.gpu_util ?? 0) / 100, `${s.gpu_util ?? 0}%`),
    meter("VRAM", (s.gpu_mem_used ?? 0) / s.gpu_limit, `${short(s.gpu_mem_used ?? 0)}/${short(s.gpu_limit)}G`),
    meter("RAM", s.ram_used / s.ram_total, `${short(s.ram_used)}/${short(s.ram_total)}G`),
    meter("CPU", (s.cpu_percent ?? 0) / 100, `${Math.round(s.cpu_percent ?? 0)}%`),
    ...running.map((j) => h("a", { class: "mm-job", href: `#${screenOf(j.kind)}`, title: j.params.prompt || "" },
      h("div", { class: "top" }, h("b", {}, label(j.kind)), h("span", {}, pct(j.progress))),
      h("div", { class: "bar" }, h("i", { style: `width:${pct(j.progress)}` })),
      h("small", {}, `${j.stage || "Starting"} · ${duration(j)}${left(j)}`))),
    waiting.length > 0 && h("div", { class: "mm-queue" }, h("b", {}, `${waiting.length} waiting`),
      waiting.slice(0, 3).map((j, n) => h("a", { href: `#${screenOf(j.kind)}`, title: j.params.prompt || "" }, `${n + 1}. ${label(j.kind)}`)),
      waiting.length > 3 && h("small", {}, `+${waiting.length - 3} more`)),
  ].filter(Boolean)); // replaceChildren would print false as text
}

// A dot on Settings when a new release is out, on Models when a model has news.
function badges() {
  const u = state.updates;
  const dot = (view, on, title) => {
    const a = document.querySelector(`nav a[data-view="${view}"]`);
    a.classList.toggle("has-news", !!on);
    a.title = on ? title : "";
  };
  dot("settings", u?.app?.available, `${brandName()} ${u?.app?.latest?.version} is available`);
  dot("models", u && (Object.keys(u.models?.models || {}).length || u.models?.new?.length), "Model updates available");
}

window.addEventListener("hashchange", route);
subscribe((w) => w === "updates" && badges());
subscribe((w) => (w === "system" || w === "jobs") && miniMonitor());
subscribe((w) => {
  if (w?.finished) onFinished(w.finished);
  if (w === "jobs" || w?.finished) activity();
});
// After a crash: what was running when the app last died (the log has the details). Stays until dismissed.
const WHAT = { image: "an image", video: "a video", faceswap: "a face swap", upscale: "an upscale", remove_background: "a background removal", avatar: "an avatar" };
async function crashNotice() {
  const c = await api.crash().catch(() => null);
  const el = document.getElementById("crash");
  if (!c) return;
  const jobs = c.jobs.map((j) => `${WHAT[j.kind] || j.kind} (${[j.model, j.fast && "Fast", j.size].filter(Boolean).join(", ")})`);
  el.replaceChildren(
    h("span", {}, `${brandName()} stopped unexpectedly last time${jobs.length ? ` while making ${jobs.join(" and ")}` : ""}.`),
    h("span", { class: "acts" },
      h("button", { class: "btn", onclick: () => api.open("logs") }, "Show log"),
      h("button", { class: "btn", onclick: () => { el.hidden = true; api.dismissCrash(); } }, "Dismiss")));
  el.hidden = false;
}

boot().then(() => {
  // App Store-restricted features switched off in brand/features.json disappear from the sidebar
  document.querySelector('nav a[data-view="faceswap"]').hidden = state.features?.face_swap === false;
  route(); badges(); crashNotice();
});
