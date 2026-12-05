// Monitor (ux2 board 7): status first. The running job on top (Open · Queue · Stop), four graphs of the last 3 minutes
// with the number and a plain reading in one tile, the memory split with Unload beside what it frees, then the jobs
// list (readable names, a status word, one or two things to do per row, empty and first-minutes states).

import { api, brandName, jobsOf, screenOf, state, subscribe } from "../store.js";
import { button, didntFinish, emptyState, fmt, friendlyError, gbs, icon, kindLabel, modelName, moreMenu, pill, statusText, stopButton } from "../kit.js";
import { h, mediaUrl, toast } from "../ui.js";
import { openQueue } from "./queue.js";
import { openInStudio, plainPrompt } from "./studio.js";

const GB = 2 ** 30;
const num = (b) => (b >= 10 * GB ? Math.round(b / GB) : (b / GB).toFixed(1)); // 25, 2.4
const gb = (b) => `${num(b)} GB`;
const clock = (s) => { const t = Math.max(0, Math.round(s)); return `${(t / 60) | 0}:${String(t % 60).padStart(2, "0")}`; };
const SCREEN = { image: "Image", video: "Video", faceswap: "Face Swap", avatars: "Avatars" };
const ENGINE = { mlx_image: "Image engine", ltx_video: "Video engine", facefusion: "Face swap engine", mlx_upscale: "Upscaler", birefnet: "Background remover" };
const MEM_COLORS = { app: "#a78bfa", other: "#ec4899", system: "#f5a65b66" };
const WINDOW = 179; // seconds from the oldest to the newest of the server's 180 samples
const RETRY_DROP = ["identity", "face_lock_note", "extend_note", "duration", "favourite"]; // written by the run, not settings
const FOLDER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/></svg>';
const INFO = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>';
const CLOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
const EJECT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5 5 13h14z"/><path d="M5 18h14"/></svg>';

const userStop = (j) => j.state === "cancelled" || (j.state === "error" && /^Stopped\b/.test(j.error || ""));
const failed = (j) => j.state === "error" && !userStop(j);
const running = () => jobsOf().filter((j) => j.state === "running").sort((a, b) => a.started - b.started);
const waiting = () => jobsOf().filter((j) => j.state === "queued").sort((a, b) => a.created - b.created);
// A job whose model can't load yet: "Waiting for memory · 74 GB needed, 40 GB free" (jobs._wait_for_memory)
export const memWait = (j) => /^Waiting for memory/.test(j.stage || "");
const engineOf = (j) => state.models.find((m) => m.id === j.model)?.engine;

function ago(t) {
  const s = Date.now() / 1000 - t;
  if (s < 60) return "just now";
  if (s < 3600) return `${(s / 60) | 0} min ago`;
  if (s < 86400) return `${(s / 3600) | 0} h ago`;
  return fmt.date(t);
}

const RATIOS = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:3": 4 / 3, "3:4": 3 / 4, "3:2": 3 / 2, "2:3": 2 / 3 };
const ratio = (w, hgt) => (w && hgt ? Object.keys(RATIOS).find((r) => Math.abs(RATIOS[r] - w / hgt) < 0.06) || `${w}×${hgt}` : "");

// "Image · 3 images", "Video · 5 s · 16:9", "Upscale ×2", "Remove background"
function jobTitle(j) {
  const p = j.params || {};
  if (j.kind === "upscale") return `Upscale ×${p.scale || 2}`;
  const more = j.kind === "image" ? `${p.count || 1} ${p.count > 1 ? "images" : "image"}`
    : j.kind === "video" ? [p.frames && p.fps && `${Math.round((p.frames - 1) / p.fps)} s`, ratio(p.width, p.height)].filter(Boolean).join(" · ")
    : j.kind === "faceswap" ? (/\.(mp4|mov|webm|m4v)$/i.test(p.target || "") ? "video" : "picture") : "";
  return [kindLabel(j.kind), more].filter(Boolean).join(" · ");
}
const jobDetail = (j) => plainPrompt(j.params || {}) || (j.params?.image || j.params?.target || "").split("/").pop();

function thumb(j, size = "") {
  const fallback = () => h("span", { class: `mon-thumb${size}`, "aria-hidden": "true" }, icon({ video: "video", faceswap: "face" }[screenOf(j.kind)] || "image"));
  if (failed(j)) return h("span", { class: `mon-thumb${size} err`, "aria-hidden": "true" }, icon("alert"));
  const out = j.outputs?.[0];
  const src = out ? (/\.(mp4|mov|webm|m4v|mkv)$/i.test(out) ? `/api/jobs/${j.id}/poster` : mediaUrl(out))
    : j.state === "running" ? `/api/jobs/${j.id}/preview?s=${encodeURIComponent(j.stage || "")}` : null;
  if (!src) return fallback();
  const img = h("img", { class: `mon-thumb${size}`, src, alt: "", loading: "lazy" });
  img.onerror = () => img.replaceWith(fallback());
  return img;
}

// ---- the page ---------------------------------------------------------------------------------------------------
export function monitorView() {
  const now = nowCard();
  const tiles = graphTiles();
  const memory = memoryCard();
  const jobs = jobsCard();
  const drive = h("span", { class: "mon-drive" });
  const head = h("div", { class: "page-head" },
    h("div", {}, h("h1", {}, "Monitor"), h("p", { class: "mon-sub" }, "What your Mac is doing now, and the last 3 minutes")),
    h("div", { class: "mon-head-acts" }, drive,
      button("quiet", "Show in Finder", { icon: FOLDER, compact: true, title: "Open the models folder in Finder", onClick: () => api.open("models").catch((e) => toast(e.message, true)) })));
  const render = (w) => {
    if (w === "system" || w === "jobs") now.render();
    if (w === "system") { tiles.render(); memory.render(); }
    if (w === "jobs" || w === "models" || w === "system") jobs.render(); // system: once a second, for the running time
    if (w === "jobs" || w === "models") memory.render();
    const s = state.system;
    drive.textContent = s?.models_free != null ? `Models folder · ${gbs(s.models_free)} GB free` : "";
  };
  const off = subscribe(render);
  ["system", "jobs"].forEach(render);
  const root = h("div", { class: "page mon" }, head, now.el, tiles.el, tiles.collecting, memory.el, jobs.el);
  root.cleanup = off;
  return root;
}

// ---- m1: the running job on top -------------------------------------------------------------------------------
function nowCard() {
  const el = h("section", { class: "card mon-now", "aria-label": "Now" });
  let shown = ""; // the job (or idle) the card was built for: progress only updates it, so focus stays put
  let parts = null;
  const build = (j) => {
    const title = h("b", { class: "mon-now-title" });
    const info = h("span", { class: "mon-now-info" });
    const detail = h("p", { class: "mon-now-detail" });
    const bar = h("i");
    const pic = h("span", { class: "mon-now-pic" }, thumb(j, " lg"));
    const queueBtn = button("secondary", "Queue", { icon: "queue", title: "Open the queue: reorder or stop jobs", onClick: () => openQueue() });
    el.replaceChildren(pic,
      h("div", { class: "mon-now-body" },
        h("div", { class: "mon-now-top" }, title, pill("running"), info), detail,
        h("div", { class: "mon-bar", role: "progressbar", "aria-label": "Progress", "aria-valuemin": 0, "aria-valuemax": 100 }, bar)),
      h("div", { class: "mon-now-acts" },
        button("secondary", `Open in ${SCREEN[screenOf(j.kind)] || "Image"}`, { onClick: () => openInStudio(j) }),
        queueBtn,
        stopButton(j, { compact: false })));
    return { title, info, detail, bar, pic, queueBtn, stage: j.stage };
  };
  const render = () => {
    const j = running()[0];
    if (!j) {
      const last = jobsOf().find((x) => x.finished);
      if (shown !== `idle:${last?.id}:${last?.state}`) {
        shown = `idle:${last?.id}:${last?.state}`;
        parts = null;
        el.replaceChildren(h("span", { class: "mon-now-pic" }, h("span", { class: "mon-thumb lg", "aria-hidden": "true" }, icon(CLOCK))),
          h("div", { class: "mon-now-body" },
            h("div", { class: "mon-now-top" }, h("b", { class: "mon-now-title" }, "Nothing running")),
            h("p", { class: "mon-now-detail" }, "The GPU is free for your next job.")));
      }
      if (last) el.querySelector(".mon-now-detail").textContent = `The GPU is free for your next job · last one ${failed(last) ? "didn't finish" : "finished"} ${ago(last.finished)}`;
      return;
    }
    if (shown !== j.id) { shown = j.id; parts = build(j); }
    const rest = statusText(j).split(" · ");
    const left = /left$/.test(rest.at(-1)) ? rest.pop().replace("~", "about ") : "";
    parts.title.textContent = rest.join(" · ");
    parts.info.textContent = [clock(Date.now() / 1000 - j.started), left].filter(Boolean).join(" · ");
    parts.detail.textContent = [plainPrompt(j.params || {}), modelName(j.model)].filter(Boolean).join(" · ");
    const p = Math.round((j.progress || 0) * 100);
    parts.bar.style.width = `${p}%`;
    parts.bar.parentElement.setAttribute("aria-valuenow", p);
    if (parts.stage !== j.stage) { parts.stage = j.stage; parts.pic.replaceChildren(thumb(j, " lg")); }
    const n = waiting().length;
    parts.queueBtn.querySelector("span:last-child").textContent = n ? `Queue · ${n} waiting` : "Queue";
  };
  return { el, render };
}

// ---- m2: graph and number in one tile, with a plain reading ---------------------------------------------------
const low = (free, total) => free / total < 0.1;
const METRICS = [
  { name: "GPU", smooth: 5, frac: (s) => (s.gpu_util ?? 0) / 100,
    value: (s) => [`${s.gpu_util ?? 0}%`, " busy"],
    read: (s, job) => { const busy = (s.gpu_util ?? 0) >= 20, k = job && kindLabel(job.kind); return job ? (busy ? `Busy with the ${k} job` : `${k} job: loading or between steps`) : busy ? "Busy with other apps" : "Idle"; } },
  { name: "GPU memory", frac: (s) => (s.gpu_mem_used ?? 0) / s.gpu_limit,
    value: (s) => [gb(s.gpu_mem_used ?? 0), ` of ${num(s.gpu_limit)}`],
    read: (s) => { const free = Math.max(0, s.gpu_limit - (s.gpu_mem_used ?? 0)); return low(free, s.gpu_limit) ? `Running low · ${gb(free)} free` : free / s.gpu_limit > 0.3 ? `Plenty free · ${gb(free)}` : `${gb(free)} free`; } },
  { name: "Memory", more: " (RAM)", frac: (s) => s.ram_used / s.ram_total,
    value: (s) => [gb(s.ram_used), ` of ${num(s.ram_total)}`],
    read: (s) => { const free = s.ram_total - s.ram_used; return low(free, s.ram_total) ? `Running low · ${gb(free)} free` : `${gb(free)} free`; } },
  { name: "CPU", frac: (s) => s.cpu_percent / 100,
    value: (s) => [`${Math.round(s.cpu_percent)}%`, state.settings?.parallel?.cpu_cores ? ` · ${state.settings.parallel.cpu_cores} cores` : ""],
    read: (s, job) => s.cpu_percent < 25 ? (job ? "Quiet: the GPU does the work" : "Quiet") : s.cpu_percent < 70 ? "Busy" : "Very busy" },
];

function graphTiles() {
  const tiles = METRICS.map((m) => {
    const value = h("span", { class: "mon-value" });
    const canvas = h("canvas", { role: "img" });
    const read = h("p", { class: "mon-read" });
    return { m, value, canvas, read, el: h("div", { class: "card mon-tile" },
      h("div", { class: "mon-tile-head" }, h("h2", {}, m.name, m.more && h("span", { class: "mon-wide" }, m.more)), value), canvas,
      h("div", { class: "mon-axis", "aria-hidden": "true" }, h("span", {}, "3 min ago"), h("span", {}, "now")), read) };
  });
  const sofar = h("span", { class: "mon-muted" });
  const fill = h("i");
  const collecting = h("div", { class: "card mon-collecting", role: "status" },
    h("p", {}, icon(INFO), h("span", {}, "Collecting samples · graphs fill in over 3 min "), sofar),
    h("div", { class: "mon-bar thin", "aria-hidden": "true" }, fill));
  const render = () => {
    const s = state.system, hist = state.history;
    if (!s) return;
    const end = hist.at(-1)?.at ?? Date.now() / 1000;
    const ran = jobsOf().filter((j) => j.started && (j.finished || end) > end - WINDOW);
    const spans = ran.map((j) => [j.started, j.finished || end]);
    const job = running()[0];
    for (const t of tiles) {
      const [big, small] = t.m.value(s);
      t.value.replaceChildren(big, h("small", {}, small));
      t.read.textContent = t.m.read(s, job);
      t.canvas.setAttribute("aria-label", `${t.m.name}${t.m.more || ""}: ${big}${small}. ${t.read.textContent}. Graph of the last 3 minutes${spans.length ? ", jobs shaded" : ""}.`);
      spark(t.canvas, hist, t.m.frac, spans, t.m.smooth);
    }
    const took = hist.length ? end - hist[0].at : 0;
    collecting.hidden = took >= WINDOW - 10; // one notice while the history is short, not one per graph
    sofar.textContent = `(${took >= 60 ? `${(took / 60) | 0} min ` : ""}${Math.round(took % 60)} s so far)`;
    fill.style.width = `${Math.min(100, (took / WINDOW) * 100)}%`;
  };
  return { el: h("div", { class: "mon-tiles" }, tiles.map((t) => t.el)), collecting, render };
}

// One graph: the samples by time (newest at the right edge), jobs that ran shaded behind with a dashed line where each
// started, a gradient line and area. `smooth`: average over that many samples (GPU load jumps 0–100% every second).
function spark(canvas, samples, frac, spans = [], smooth = 1) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(canvas.clientWidth * dpr), hgt = Math.round(canvas.clientHeight * dpr);
  if (!w || !hgt) return;
  if (canvas.width !== w || canvas.height !== hgt) Object.assign(canvas, { width: w, height: hgt });
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, w, hgt);
  if (!samples.length) return;
  const css = getComputedStyle(canvas);
  const end = samples.at(-1).at;
  const x = (t) => w * (1 - (end - t) / WINDOW);
  const y = (v) => hgt - 2 * dpr - Math.max(0, Math.min(1, v)) * (hgt - 6 * dpr);
  for (const [a, b] of spans) {
    const x0 = Math.max(0, x(a)), x1 = Math.min(w, x(b));
    if (x1 <= x0) continue;
    ctx.globalAlpha = 0.06;
    ctx.fillStyle = css.getPropertyValue("--text") || "#fff";
    ctx.fillRect(x0, 0, Math.max(x1 - x0, dpr), hgt);
    if (x(a) >= 0) {
      ctx.globalAlpha = 0.7;
      ctx.strokeStyle = css.getPropertyValue("--accent") || "#a78bfa";
      ctx.lineWidth = dpr;
      ctx.setLineDash([2 * dpr, 3 * dpr]);
      ctx.beginPath(); ctx.moveTo(x0 + dpr / 2, 0); ctx.lineTo(x0 + dpr / 2, hgt); ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  ctx.globalAlpha = 1;
  if (samples.length < 2) return;
  const vals = samples.map((_, i) => {
    const from = Math.max(0, i - smooth + 1);
    let sum = 0;
    for (let k = from; k <= i; k++) sum += frac(samples[k]);
    return sum / (i - from + 1);
  });
  const first = x(samples[0].at);
  const line = ctx.createLinearGradient(first, 0, w, 0);
  line.addColorStop(0, "#8b5cf6"); line.addColorStop(0.55, "#ec4899"); line.addColorStop(1, "#f5a65b");
  ctx.beginPath();
  samples.forEach((s, i) => (i ? ctx.lineTo(x(s.at), y(vals[i])) : ctx.moveTo(x(s.at), y(vals[i]))));
  ctx.strokeStyle = line; ctx.lineWidth = 1.6 * dpr; ctx.lineJoin = "round"; ctx.stroke();
  ctx.lineTo(x(end), hgt); ctx.lineTo(first, hgt); ctx.closePath();
  const area = ctx.createLinearGradient(0, 0, 0, hgt);
  area.addColorStop(0, "rgba(236, 72, 153, .30)"); area.addColorStop(1, "rgba(139, 92, 246, 0)");
  ctx.fillStyle = area; ctx.fill();
}

// ---- m3: the memory split names our engines; Unload sits beside the memory it frees ---------------------------
function memoryCard() {
  const total = h("span", { class: "mon-muted" });
  const bar = h("div", { class: "mon-membar", role: "img" });
  const legend = h("div", { class: "mon-legend" });
  const acts = h("div", { class: "mon-unload" });
  const el = h("section", { class: "card mon-memory", "aria-labelledby": "mon-mem-h" },
    h("div", { class: "mon-card-head" }, h("h2", { id: "mon-mem-h" }, "Memory"), total), bar, h("div", { class: "mon-legend-row" }, legend, acts));
  let shownActs = null;
  const render = () => {
    const s = state.system;
    if (!s?.memory) return;
    const m = s.memory, loaded = s.engines || [];
    const ours = [brandName(), loaded.map((e) => ENGINE[e.name] || e.name).join(", ")].filter(Boolean).join(" · ");
    const parts = [["app", ours || "This app", m.app], ["other", "Other apps", m.other], ["system", "macOS and cache", m.system]];
    total.textContent = `${num(s.ram_total)} GB unified · shared by the GPU and apps`;
    bar.setAttribute("aria-label", parts.map(([, n, v]) => `${n} ${gb(v)}`).concat(`Free ${gb(m.free)}`).join(", "));
    bar.replaceChildren(...parts.map(([k, , v]) => h("span", { style: `width:${(v / s.ram_total) * 100}%;background:${MEM_COLORS[k]}` })));
    legend.replaceChildren(...parts.map(([k, n, v]) => h("span", {}, h("i", { style: `background:${MEM_COLORS[k]}` }), n, h("b", {}, gb(v)))),
      h("span", {}, h("i", { class: "free" }), "Free", h("b", {}, gb(m.free))));
    const busy = new Set(running().map(engineOf));
    const key = loaded.map((e) => `${e.name}:${e.memory != null ? num(e.memory) : ""}:${busy.has(e.name)}`).join();
    if (key === shownActs) return; // redraw the buttons only on a change, so keyboard focus stays
    shownActs = key;
    acts.replaceChildren(...(loaded.length ? loaded.map((e) => {
      const name = ENGINE[e.name] || e.name;
      const b = button("secondary", `Unload ${name}${e.memory ? ` · frees ${gb(e.memory)}` : ""}`, { icon: EJECT, compact: true,
        disabled: busy.has(e.name), title: busy.has(e.name) ? "Busy with a job: unload it when the job is done" : "Free this model's memory; the next job loads it again",
        onClick: () => api.unloadEngine(e.name).then(() => toast(`${name} unloaded`)).catch((err) => toast(`Couldn't unload ${name}: ${err.message}`, true)) });
      return b;
    }) : [h("span", { class: "mon-muted" }, "No model loaded · the next job loads one")]));
  };
  return { el, render };
}

// ---- m4–m6: the jobs list --------------------------------------------------------------------------------------
const FILTERS = [["all", "All", () => true], ["running", "Running", (j) => j.state === "running"], ["waiting", "Waiting", (j) => j.state === "queued"], ["failed", "Didn't finish", failed]];
const LIMIT = 50;
const LOG = { label: "Show log", run: () => api.open("logs").catch((e) => toast(e.message, true)) };

async function runAgain(j, keepSeed) {
  const drop = keepSeed ? RETRY_DROP : [...RETRY_DROP, "seed"]; // run again: a new seed, a new picture
  const params = Object.fromEntries(Object.entries(j.params || {}).filter(([k]) => !drop.includes(k)));
  try {
    await api.submit(j.kind, j.model, params);
    toast(`${jobTitle(j)} started`);
  } catch (e) { toast(friendlyError(e, { kind: j.kind }).reason || e.message, true); }
}

function jobsCard() {
  let filter = "all", shown = "";
  const chips = h("div", { class: "chips", role: "group", "aria-label": "Show" });
  const side = h("span", { class: "mon-muted" });
  const body = h("tbody");
  const table = h("table", { class: "mon-jobs" },
    h("colgroup", {}, ["c-pic", "c-job", "c-model", "c-status", "c-took", "c-when", "c-acts"].map((c) => h("col", { class: c }))),
    h("thead", {}, h("tr", {}, h("th", {}, h("span", { class: "sr-only" }, "Picture")), h("th", {}, "Job"), h("th", {}, "Model"), h("th", {}, "Status"),
      h("th", { class: "num" }, "Took"), h("th", { class: "num" }, "When"), h("th", { class: "num" }, "Actions"))), body);
  const empty = h("div", { class: "mon-empty" });
  const el = h("section", { class: "card mon-jobs-card", "aria-labelledby": "mon-jobs-h" },
    h("div", { class: "mon-card-head" }, h("div", { class: "mon-jobs-title" }, h("h2", { id: "mon-jobs-h" }, "Jobs"), chips), side), table, empty);

  const row = (j) => {
    const isRun = j.state === "running", isWait = j.state === "queued", bad = failed(j), mem = isRun && memWait(j);
    const head = statusText(j).split(" · ")[0];
    const status = mem ? pill("waiting", { tone: "warn", label: "Waiting for memory" })
      : isRun ? pill("running", { label: `${/ of /.test(head) ? `${head} · ` : ""}${Math.round((j.progress || 0) * 100)}%` })
      : isWait ? pill(j) // Waiting #n among the waiting jobs only
      : bad ? pill("error") // "Didn't finish"; the line and reason under the job
      : pill(j);
    const where = SCREEN[screenOf(j.kind)] || "Image";
    const open = () => button("secondary", `Open in ${where}`, { compact: true, attrs: { "data-act": "open" }, onClick: () => openInStudio(j) });
    const stop = () => button("secondary", "", { icon: "stop", compact: true, title: isWait ? "Stop: take this job out of the queue" : `Stop this ${kindLabel(j.kind).toLowerCase()}`, attrs: { "data-act": "stop" },
      onClick: () => api.cancel(j.id).catch((e) => toast(e.message, true)) });
    const again = { label: "Run again", run: () => runAgain(j, false) };
    const more = (items) => moreMenu(items.filter(Boolean), { compact: true, label: `More for ${jobTitle(j)}` });
    const acts = isRun ? [mem ? null : open(), stop()]
      : isWait ? [stop()]
      : bad ? [button("secondary", "Try again", { compact: true, attrs: { "data-act": "retry" }, onClick: () => runAgain(j, true) }), more([again, LOG])]
      : j.outputs?.length ? [open(), more([again, { label: "Show in Gallery", href: "#gallery" }])]
      : [button("secondary", "Run again", { compact: true, attrs: { "data-act": "again" }, onClick: () => runAgain(j, false) }), more([LOG])];
    const why = bad && didntFinish(j);
    const took = !j.started ? "—" : j.finished ? fmt.duration(j.finished - j.started) : clock(Date.now() / 1000 - j.started); // a running one ticks as a clock
    return h("tr", { "data-id": j.id, class: bad ? "bad" : "" },
      h("td", { class: "c-pic" }, thumb(j)),
      h("td", { class: "c-job" }, h("div", { class: "mon-job-name" }, jobTitle(j)), h("div", { class: "mon-job-detail" }, jobDetail(j)),
        why && h("div", { class: "mon-job-why" }, !/didn't finish$/.test(why.line) && h("b", {}, `${why.line}.`), " ", why.reason && h("span", {}, why.reason))),
      h("td", { class: "c-model" }, modelName(j.model)),
      h("td", { class: "c-status" }, status),
      h("td", { class: "num mon-muted" }, isWait ? "—" : took),
      h("td", { class: "num mon-muted" }, isRun ? "now" : isWait ? "queued" : ago(j.finished || j.created)),
      h("td", { class: "c-acts" }, h("div", {}, acts.filter(Boolean))));
  };

  const render = () => {
    const wait = waiting();
    const all = [...running(), ...wait, ...jobsOf().filter((j) => j.state !== "running" && j.state !== "queued").sort((a, b) => (b.finished || b.created) - (a.finished || a.created))];
    const counts = Object.fromEntries(FILTERS.map(([k, , f]) => [k, all.filter(f).length]));
    if (!counts[filter]) filter = "all";
    const list = all.filter(FILTERS.find(([k]) => k === filter)[2]).slice(0, LIMIT);
    const key = [filter, ...FILTERS.map(([k]) => counts[k]), ...list.map((j) => `${j.id}:${j.state}:${j.stage}:${Math.round((j.progress || 0) * 100)}:${j.outputs?.length}:${j.finished ? ago(j.finished) : j.started && Math.round(Date.now() / 1000 - j.started)}`), state.models.length].join("|");
    if (key === shown) return;
    shown = key;
    const focus = document.activeElement, back = el.contains(focus) && (focus.closest("tr")?.dataset.id ? [focus.closest("tr").dataset.id, focus.dataset.act] : ["chip", focus.dataset.f]);
    chips.replaceChildren(...FILTERS.filter(([k]) => all.length && (k === "all" || counts[k])).map(([k, label]) =>
      h("button", { type: "button", class: `chip sm${k === filter ? " on" : ""}`, "aria-pressed": String(k === filter), "data-f": k, onclick: () => { filter = k; shown = ""; render(); } }, `${label} · ${counts[k]}`)));
    const link = h("a", { href: "#gallery" }, "Gallery");
    side.replaceChildren(...(all.length > LIMIT ? [`Last ${LIMIT} · older ones are in `, link] : all.length ? [h("a", { href: "#gallery", class: "mon-link" }, "Show all in Gallery ›")] : []));
    body.replaceChildren(...list.map(row));
    table.hidden = !all.length;
    empty.replaceChildren(...(all.length ? [] : [emptyState({ icon: CLOCK, title: "No jobs yet", text: "Jobs you start in Image, Video or Face Swap show here with their time and result.", actions: [{ label: "Make an image", href: "#image" }] })]));
    empty.hidden = !!all.length;
    if (back) (back[0] === "chip" ? chips.querySelector(`[data-f="${back[1]}"]`) : body.querySelector(`tr[data-id="${back[0]}"] [data-act="${back[1]}"]`))?.focus();
  };
  return { el, render };
}
