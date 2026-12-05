// Queue drawer (i3, board S4): slides over from the sidebar job card. The running job (Stop) and the waiting ones, which you
// reorder by dragging (or with ↑ ↓ on a row's handle) or stop, plus Stop all waiting. Order: GET/PUT /api/queue.
// Each waiting job says about how long it takes and the header when all is done; jobs that didn't finish today are
// listed under them with Try again.

import { api, jobsOf, screenOf, setting, state, subscribe } from "../store.js";
import { button, didntFinish, icon, pill, statusText, stopButton } from "../kit.js";
import { h, pct, toast } from "../ui.js";
import { plainPrompt, RETRY_DROP } from "./studio.js";

const KIND = { image: "Image", video: "Video", faceswap: "Face Swap", upscale: "Upscale", remove_background: "Remove background", avatar: "Avatar" };
const ICON = {
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
  video: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/>',
  faceswap: '<circle cx="9" cy="9" r="3"/><circle cx="16" cy="9" r="3"/><path d="M3 19c1-3 3.5-4.5 6-4.5s5 1.5 6 4.5M14 14.6c2.4 0 4.5 1.4 5.5 4.4"/>',
};
const svg = (paths, cls = "") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const GRIP = svg('<circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/>', "grip");
const X = svg('<path d="M6 6l12 12M18 6 6 18"/>');
const RATIOS = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:3": 4 / 3, "3:4": 3 / 4, "3:2": 3 / 2, "2:3": 2 / 3 };
const ratio = (w, h) => w && h ? Object.keys(RATIOS).find((r) => Math.abs(RATIOS[r] - w / h) < 0.06) || `${w}×${h}` : "";
const modelName = (id) => state.models.find((m) => m.id === id)?.name || id;

// "Video · 5 s · 16:9", "Image · 4 images", "Face Swap · video", "Upscale ×2"
function title(j) {
  const p = j.params;
  const more = j.kind === "image" ? (p.count > 1 ? `${p.count} images` : ratio(p.width, p.height))
    : j.kind === "video" ? [p.frames && p.fps && `${Math.round((p.frames - 1) / p.fps)} s`, ratio(p.width, p.height)].filter(Boolean).join(" · ")
    : j.kind === "faceswap" ? (/\.(mp4|mov|webm|m4v)$/i.test(p.target || "") ? "video" : "picture")
    : j.kind === "upscale" ? `×${p.scale || 2}` : "";
  return [KIND[j.kind] || j.kind, more].filter(Boolean).join(j.kind === "upscale" ? " " : " · ");
}
// What it is in words: a face swap names its face and picture ("Mira onto “raincoat street.jpg”"), never a stored file name
const what = (j) => {
  const p = j.params;
  if (j.kind === "faceswap") return `${p.source_name || "A face"} onto ${p.target_name ? `“${p.target_name}”` : `the ${/\.(mp4|mov|webm|m4v)$/i.test(p.target || "") ? "video" : "picture"}`}`;
  return [plainPrompt(p), ["upscale", "remove_background"].includes(j.kind) && modelName(j.model)].filter(Boolean).join(" · ");
};
const isVid = (name) => /\.(mp4|mov|webm|m4v)$/i.test(name || "");
const upload = (name) => `/uploads/${encodeURIComponent(name)}`;

// About how long a job takes (seconds): the last runs of the same kind and model on this Mac (per image or per frame),
// else a typical time. shortcut: with Jobs at once above 1 the total is an upper bound; fine until people ask for more.
const TYPICAL = { image: 45, video: 240, faceswap: 20, upscale: 120, remove_background: 10, avatar: 120 };
const units = (j) => j.kind === "image" ? j.params.count || 1 : j.kind === "video" ? j.params.frames || 121 : j.kind === "faceswap" && isVid(j.params.target) ? 10 : 1;
function estimate(j) {
  const past = jobsOf().filter((x) => x.state === "done" && x.kind === j.kind && x.model === j.model && x.started && x.finished
    && (j.kind !== "faceswap" || isVid(x.params.target) === isVid(j.params.target))).slice(0, 5);
  if (!past.length) return (TYPICAL[j.kind] || 60) * (j.kind === "video" ? units(j) / 121 : j.kind === "image" ? units(j) * (/turbo/.test(j.model) ? 0.3 : 1) : 1);
  const each = past.map((x) => (x.finished - x.started) / units(x)).sort((a, b) => a - b)[past.length >> 1]; // the median run
  return each * units(j);
}
const remaining = (j) => j.started && j.progress >= 0.03 ? (Date.now() / 1000 - j.started) * (1 - j.progress) / j.progress : Math.max(0, estimate(j) - (j.started ? Date.now() / 1000 - j.started : 0));
const about = (s) => s < 60 ? `~${Math.max(5, Math.round(s / 5) * 5)} s` : `~${Math.round(s / 60)} min`;
const ago = (t) => { const m = Math.round((Date.now() / 1000 - t) / 60); return m < 1 ? "Just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
const DAY = 86400;
const dismissed = new Set(); // "Didn't finish" rows closed while the app runs

let open = null; // the drawer while it is open

export function openQueue() {
  if (open) return open.focus();
  const back = document.activeElement;
  let order = []; // waiting ids in run order (the server's)
  let shownRunning = "", shownWaiting = "", shownLost = "";
  const live = h("div", { class: "sr-only", "aria-live": "polite" });
  const running = h("div", { class: "q-list" });
  const waiting = h("div", { class: "q-list", role: "list" });
  const count = h("span", { class: "label" }), total = h("span", { class: "muted q-total" });
  const failedLabel = h("span", { class: "label" }), failed = h("div", { class: "q-list", role: "list" });
  const cancelAll = h("button", { class: "btn q-cancel-all", onclick: async () => {
    const ids = waitingJobs().map((j) => j.id);
    await Promise.all(ids.map((id) => api.cancel(id).catch(() => {})));
    toast(`Stopped ${ids.length} waiting ${ids.length === 1 ? "job" : "jobs"}`);
  } }, "Stop all waiting");
  const closeBtn = h("button", { class: "btn q-close", title: "Close (Esc)", "aria-label": "Close the queue", html: X, onclick: () => close() });
  const panel = h("aside", { class: "queue-drawer", role: "dialog", "aria-modal": "true", "aria-labelledby": "queue-title" },
    h("div", { class: "q-head" }, h("h2", { id: "queue-title" }, "Queue"), closeBtn),
    h("span", { class: "label" }, "Running"), running,
    h("div", { class: "q-sub" }, count, total), waiting,
    failedLabel, failed,
    h("div", { class: "q-foot" }, h("span", { class: "muted q-hint" }, ""), cancelAll), live);
  const scrim = h("div", { class: "queue-scrim", onclick: (e) => { if (e.target === scrim) close(); } }, panel);

  // queued jobs in run order: the server's order first, then any it does not know yet (another copy's), oldest first
  const waitingJobs = () => {
    const q = jobsOf().filter((j) => j.state === "queued");
    const at = (j) => (order.includes(j.id) ? order.indexOf(j.id) : 1e6 + j.created);
    return q.sort((a, b) => at(a) - at(b));
  };
  const refresh = () => api.waiting().then((ids) => { order = ids; render(); }).catch(() => {});

  const move = async (id, to, focus) => {
    const ids = waitingJobs().map((j) => j.id).filter((x) => order.includes(x));
    const from = ids.indexOf(id);
    if (from < 0 || to < 0 || to >= ids.length || to === from) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    order = ids;
    render();
    try { order = await api.reorder(ids); } catch (e) { toast(e.message, true); await refresh(); }
    render();
    live.textContent = `${title(state.jobs.get(id))} moved to #${order.indexOf(id) + 1}`;
    if (focus) waiting.querySelector(`[data-id="${id}"] .q-grip`)?.focus();
  };

  let dragging = null;
  const row = (j, n) => {
    const grip = h("button", { class: "q-grip", html: GRIP, title: "Drag, or press ↑ ↓, to move", "aria-label": `Move ${title(j)}, number ${n + 1} of the waiting jobs; use the up and down arrow keys`,
      onkeydown: (e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); move(j.id, n + (e.key === "ArrowUp" ? -1 : 1), true); } } });
    const p = j.params, faces = j.kind === "faceswap" && p.source && p.target && !isVid(p.target); // the face over its picture
    const el = h("div", { class: "q-row", role: "listitem", draggable: "true", "data-id": j.id },
      grip,
      faces ? h("span", { class: "q-icon q-pair", "aria-hidden": "true" }, h("img", { src: upload(p.target), alt: "" }), h("img", { src: upload(p.source), alt: "" }))
        : h("span", { class: "q-icon", html: svg(ICON[screenOf(j.kind)] || ICON.image) }),
      h("div", { class: "q-text" }, h("b", {}, title(j)), h("small", { title: what(j) || null }, [about(estimate(j)), what(j)].filter(Boolean).join(" · "))),
      pill("queued", { n: n + 1 }),
      stopButton(j, { attrs: { "aria-label": `Stop ${title(j)}` } }));
    el.ondragstart = (e) => { dragging = j.id; el.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", j.id); };
    el.ondragend = () => { dragging = null; el.classList.remove("dragging"); waiting.querySelectorAll(".over").forEach((x) => x.classList.remove("over", "below")); };
    el.ondragover = (e) => {
      if (!dragging || dragging === j.id) return;
      e.preventDefault();
      const below = e.offsetY > el.offsetHeight / 2;
      waiting.querySelectorAll(".over").forEach((x) => x !== el && x.classList.remove("over", "below"));
      el.classList.add("over");
      el.classList.toggle("below", below);
    };
    el.ondragleave = () => el.classList.remove("over", "below");
    el.ondrop = (e) => {
      e.preventDefault();
      const ids = waitingJobs().map((x) => x.id);
      const from = ids.indexOf(dragging), target = n + (el.classList.contains("below") ? 1 : 0);
      move(dragging, target > from ? target - 1 : target);
    };
    return el;
  };

  const runCard = (j) => {
    const img = h("img", { alt: "", src: `/api/jobs/${j.id}/preview?t=${Date.now()}`, onerror: (e) => e.target.replaceWith(h("span", { class: "q-icon big", html: svg(ICON[screenOf(j.kind)] || ICON.image) })) });
    const head = h("b"), eta = h("span", { class: "muted" }), fill = h("i");
    const el = h("div", { class: "q-run" },
      h("div", { class: "q-run-top" }, img,
        h("div", { class: "q-text" }, h("div", { class: "q-line" }, head, eta), h("small", {}, what(j)), h("div", { class: "bar" }, fill))),
      h("div", { class: "q-run-acts" }, stopButton(j, { attrs: { "aria-label": `Stop ${title(j)}` } })));
    el.update = (job) => {
      head.textContent = statusText(job).replace(/ · ~[^·]* left$/, ""); // "Image 1 of 3 · step 14 of 30", as on the screen
      eta.textContent = job.progress >= 0.03 ? `${about(remaining(job))} left` : "";
      fill.style.width = pct(job.progress);
    };
    return el;
  };

  // a job that didn't finish (today): why in a line, Try again (the same job, queued again) or close the row
  const failedRow = (j) => {
    const d = didntFinish(j), why = (d.short || d.reason || "").replace(/^Waited \d+ min; /, "").replace(/ is needed\.?$/, " was needed");
    const forget = () => { dismissed.add(j.id); render(); };
    return h("div", { class: "q-row q-failed", role: "listitem", "data-id": j.id },
      h("span", { class: "q-icon q-err" }, icon("alert")),
      h("div", { class: "q-text" }, h("b", {}, d.line), h("small", { title: d.reason || null }, [ago(j.finished || j.created), why].filter(Boolean).join(" · "))),
      button("secondary", "Try again", { compact: true, onClick: async () => {
        try { await api.submit(j.kind, j.model, Object.fromEntries(Object.entries(j.params).filter(([k]) => !RETRY_DROP.includes(k)))); forget(); }
        catch (e) { toast(e.message, true); }
      } }),
      button("quiet", "", { icon: "close", title: `Dismiss ${d.line}`, compact: true, onClick: forget }));
  };

  const render = () => {
    const run = jobsOf().filter((j) => j.state === "running").reverse();
    const runKey = run.map((j) => j.id).join();
    if (runKey !== shownRunning) {
      shownRunning = runKey;
      running.replaceChildren(...(run.length ? run.map(runCard) : [h("p", { class: "muted q-empty" }, "Nothing is running.")]));
    }
    run.forEach((j, i) => running.children[i]?.update?.(j));
    const wait = waitingJobs();
    const waitKey = wait.map((j) => `${j.id}:${j.params.prompt}`).join();
    if (waitKey !== shownWaiting) {
      const focused = waiting.contains(document.activeElement) && document.activeElement.closest(".q-row")?.dataset.id;
      const before = [...waiting.querySelectorAll(".q-row")].map((r) => r.dataset.id);
      shownWaiting = waitKey;
      waiting.replaceChildren(...(wait.length ? wait.map(row) : [h("p", { class: "muted q-empty" }, "No jobs are waiting.")]));
      if (focused) { // a stopped row is gone: the next row, else the one before, else Close keeps the focus in the drawer
        const i = before.indexOf(focused), grip = (id) => waiting.querySelector(`[data-id="${id}"] .q-grip`);
        const id = [focused, ...before.slice(i + 1), ...before.slice(0, i).reverse()].find(grip);
        (id ? grip(id) : closeBtn).focus();
      }
    }
    count.textContent = `Waiting · ${wait.length}`;
    const rest = run.reduce((x, j) => x + remaining(j), 0) + wait.reduce((x, j) => x + estimate(j), 0);
    const end = new Date(Date.now() + rest * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    total.replaceChildren(...(wait.length ? ["All done in ", h("b", {}, about(rest)), ` · about ${end}`] : []));
    const lost = jobsOf().filter((j) => j.state === "error" && !/^Stopped\b/.test(j.error || "") && !dismissed.has(j.id)
      && (j.finished || j.created) > Date.now() / 1000 - DAY);
    const lostKey = lost.map((j) => j.id).join();
    if (lostKey !== shownLost) {
      const at = failed.contains(document.activeElement) ? [...failed.children].indexOf(document.activeElement.closest(".q-row")) : -1;
      shownLost = lostKey;
      failed.replaceChildren(...lost.map(failedRow));
      if (at >= 0) (failed.children[Math.min(at, failed.children.length - 1)]?.querySelector("button") || closeBtn).focus(); // the next row
    }
    failedLabel.hidden = failed.hidden = !lost.length;
    failedLabel.textContent = `Didn't finish · ${lost.length}`;
    cancelAll.disabled = !wait.length;
    const n = setting("parallel_jobs") || 1;
    panel.querySelector(".q-hint").textContent = `Drag to reorder. ${n > 1 ? `Up to ${n} jobs run at a time.` : "One job runs at a time."}`;
  };

  let seen = "";
  const off = subscribe((w) => {
    if (w !== "jobs" && !w?.finished) return;
    const ids = jobsOf().filter((j) => j.state === "queued").map((j) => j.id).sort().join();
    if (ids !== seen) { seen = ids; refresh(); } // a job joined or left the queue: ask for the order again
    render();
  });
  const keys = (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") e.stopPropagation(); // the canvas behind must not flip
    else if (e.key === "Tab") { // focus stays in the drawer
      const f = [...panel.querySelectorAll("button:not(:disabled)")].filter((b) => b.offsetParent);
      if (e.shiftKey ? document.activeElement === f[0] : document.activeElement === f.at(-1)) { e.preventDefault(); (e.shiftKey ? f.at(-1) : f[0]).focus(); }
    }
  };
  const close = () => {
    off();
    document.removeEventListener("keydown", keys, true);
    scrim.classList.remove("in");
    setTimeout(() => scrim.remove(), 200);
    open = null;
    (back?.offsetParent ? back : document.querySelector(".mm-top"))?.focus(); // "n waiting ›" hides when the queue empties
  };
  document.addEventListener("keydown", keys, true);
  document.body.append(scrim);
  render();
  refresh();
  requestAnimationFrame(() => scrim.classList.add("in"));
  closeBtn.focus();
  open = panel;
}
