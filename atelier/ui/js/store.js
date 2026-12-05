// App state + the server connection. Views read `state` and re-render on `subscribe`.

let promptsCache; // example prompts, loaded once per window
export const state = { models: [], avatars: [], jobs: new Map(), system: null, history: [], settings: null, updates: null, brand: {}, waiting: [] }; // waiting: queued ids in run order (the server's)
// The product's shown name, from brand/brand.json (one file for the whole app; see its _about).
export const brandName = () => state.brand.name ?? "";
const listeners = new Set();

export const subscribe = (fn) => (listeners.add(fn), () => listeners.delete(fn));
const emit = (what) => listeners.forEach((fn) => fn(what));

async function call(method, path, body, raw = false) {
  const res = await fetch(path, {
    method,
    headers: raw ? {} : { "Content-Type": "application/json" },
    body: raw ? body : body && JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.json().then((j) => j.detail).catch(() => res.statusText);
    throw new Error(detail);
  }
  return res.json();
}

export const api = {
  models: async () => { state.models = await call("GET", "/api/models"); emit("models"); },
  install: (id) => call("POST", `/api/models/${id}/install`).then(() => api.models()),
  pauseModel: (id) => call("POST", `/api/models/${id}/pause`),
  cancelModel: (id) => call("POST", `/api/models/${id}/cancel`),
  laterModel: (id) => call("POST", `/api/models/${id}/later`).then(() => api.updates()),
  removeModel: (id) => call("DELETE", `/api/models/${id}`).then(async (r) => { await api.models(); return r; }),
  revealModel: (id) => call("POST", `/api/models/${id}/reveal`),
  modelsDisk: () => call("GET", "/api/models/disk"),
  // the full list from the server; also after the live connection drops, so nothing stays at a stale status
  jobs: async () => setJobs(await call("GET", "/api/jobs")),
  submit: async (kind, model, params) => {
    const job = await call("POST", "/api/jobs", { kind, model, params });
    if (!state.jobs.has(job.id)) { state.jobs.set(job.id, job); emit("jobs"); } // shown at once, even if the live connection is down
    return job;
  },
  cancel: (id) => call("POST", `/api/jobs/${id}/cancel`),
  remove: async (id, index) => {
    await call("DELETE", `/api/jobs/${id}${index == null ? "" : `?index=${index}`}`);
    const job = state.jobs.get(id);
    if (index != null && (job?.outputs.length > 1 || job?.state === "running")) job.outputs.splice(index, 1);
    else state.jobs.delete(id);
    emit("jobs");
  },
  // Move to Trash: outputs to the Trash (all of them: the whole run goes) -> undo token; untrash puts them back
  trash: async (id, indices) => { const r = await call("POST", `/api/jobs/${id}/trash`, { indices }); if (r.job) state.jobs.set(id, r.job); else state.jobs.delete(id); emit("jobs"); return r.undo; },
  untrash: async (id, undo) => { state.jobs.set(id, await call("POST", `/api/jobs/${id}/untrash`, { undo })); emit("jobs"); },
  waiting: () => call("GET", "/api/queue").then((r) => { state.waiting = r.waiting; emit("queue"); return r.waiting; }),
  reorder: (ids) => call("PUT", "/api/queue", { waiting: ids }).then((r) => { state.waiting = r.waiting; emit("queue"); return r.waiting; }),
  reveal: (id) => call("POST", `/api/jobs/${id}/reveal`),
  favourite: async (id, on) => { const job = await call("POST", `/api/jobs/${id}/favourite`, { on }); state.jobs.set(id, job); emit("jobs"); },
  useResult: (id, index = 0) => call("POST", `/api/jobs/${id}/use?index=${index}`),
  frameOf: (id, index = 0, at = "last") => call("POST", `/api/jobs/${id}/frame?index=${index}&at=${at}`), // a clip's frame as an upload
  save: (id, index) => call("POST", `/api/jobs/${id}/save${index == null ? "" : `?index=${index}`}`),
  prompts: (fresh = false) => (fresh || !promptsCache ? (promptsCache = call("GET", "/api/prompts").catch((e) => { promptsCache = null; throw e; })) : promptsCache),
  savePreset: (body) => call("POST", "/api/prompts/presets", body),
  promptHelper: () => call("GET", "/api/prompts/helper"),
  deletePreset: (kind, label) => call("DELETE", `/api/prompts/presets?kind=${kind}&label=${encodeURIComponent(label)}`),
  useSample: (file) => call("POST", `/api/samples/${encodeURIComponent(file)}`),
  faces: (name) => call("GET", `/api/uploads/${encodeURIComponent(name)}/faces`),
  upload: (file) => call("PUT", `/api/uploads/${encodeURIComponent(file.name)}`, file, true),
  settings: async () => { state.settings = await call("GET", "/api/settings"); applyTheme(); emit("settings"); },
  saveSettings: async (values) => {
    state.settings = await call("PUT", "/api/settings", values);
    applyTheme();
    emit("settings");
  },
  pickFolder: () => call("POST", "/api/pick-folder").then((r) => r.path),
  open: (what) => call("POST", `/api/open/${what}`),
  storage: () => call("GET", "/api/storage"),
  crash: () => call("GET", "/api/crash"),
  dismissCrash: () => call("POST", "/api/crash/dismiss"),
  restart: () => call("POST", "/api/restart"),
  unload: () => call("POST", "/api/engines/unload"),
  unloadEngine: (name) => call("POST", `/api/engines/${name}/unload`),
  hf: () => call("GET", "/api/hf"),
  hfLogin: (token) => call("POST", "/api/hf/login", { token }),
  hfLogout: () => call("POST", "/api/hf/logout"),
  updates: async () => { state.updates = await call("GET", "/api/updates"); emit("updates"); },
  checkUpdates: async () => {
    state.updates = await call("POST", "/api/updates/check");
    emit("updates");
    await api.models();
  },
  applyUpdate: () => call("POST", "/api/updates/apply"),
  avatars: async () => { state.avatars = await call("GET", "/api/avatars"); emit("avatars"); },
  createAvatar: (body) => call("POST", "/api/avatars", body).then(async (r) => { if (r.job) setJob(r.job); await api.avatars(); return r; }),
  patchAvatar: (id, body) => call("PATCH", `/api/avatars/${id}`, body).then(async (r) => { await api.avatars(); return r; }),
  drawAvatar: (id, body = {}) => call("POST", `/api/avatars/${id}/draw`, body).then(async (r) => { setJob(r.job); await api.avatars(); return r; }),
  deleteAvatar: (id) => call("DELETE", `/api/avatars/${id}`).then(() => api.avatars()),
  detectPeople: (photos) => call("POST", "/api/avatars/detect", { photos }),
  addAvatarPhotos: (id, photos) => call("POST", `/api/avatars/${id}/photos`, { photos }).then(async (r) => { setJob(r.job); await api.avatars(); return r; }),
  acceptAvatar: (id) => call("POST", `/api/avatars/${id}/accept`).then(() => api.avatars()),
};

function setJob(job) { if (!state.jobs.has(job.id)) { state.jobs.set(job.id, job); emit("jobs"); } }
export const avatarOf = (id) => state.avatars.find((a) => a.id === id);
export const MAX_TEAM = 3; // avatars in one picture or video (avatars.MAX_TEAM on the server)
// A job's avatars: params.avatars (several), or params.avatar (one, as before)
export const teamOf = (p) => p?.avatars || (p?.avatar ? [p.avatar] : []);
// Each avatar's likeness in output i: {id: score} for several, a plain number for one
export function likeness(p, i = 0) {
  const x = p.identity?.[i];
  if (x == null) return {};
  return typeof x === "number" ? { [teamOf(p)[0]]: x } : x;
}

export const setting = (key) => state.settings?.values[key];

function applyTheme() {
  const theme = setting("theme");
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export const screenOf = (kind) => ({ upscale: "image", remove_background: "image", avatar: "avatars" })[kind] || kind; // these live with their image; drawing an avatar with Avatars
export const jobsOf = (kind) =>
  [...state.jobs.values()].filter((j) => !kind || screenOf(j.kind) === kind).sort((a, b) => b.created - a.created);
export const activeJob = () => [...state.jobs.values()].find((j) => j.state === "running");
export const queued = () => [...state.jobs.values()].filter((j) => j.state === "queued");
export const modelsOf = (kind) => state.models.filter((m) => m.kind === kind);

// The full job list (from the server, or the snapshot every live connection starts with): nothing stays at a stale status
function setJobs(fresh) {
  const before = state.jobs;
  state.jobs = new Map(fresh.map((j) => [j.id, j]));
  emit("jobs");
  if (fresh.some((j) => j.state === "queued")) api.waiting().catch(() => {});
  for (const j of fresh) if (before.get(j.id)?.state === "running" && j.state !== "running") emit({ finished: j });
}

function connect() {
  const ws = new WebSocket(`ws://${location.host}/api/events`);
  let heard = Date.now();
  // the server speaks every second: silence means a dead link (sleep, Wi-Fi change) that may never fire onclose
  const watch = setInterval(() => { if (Date.now() - heard > 10000) { ws.onclose = null; ws.close(); clearInterval(watch); connect(); } }, 2000);
  ws.onmessage = (e) => {
    heard = Date.now();
    const msg = JSON.parse(e.data);
    if (msg.type === "jobs") setJobs(msg.items);
    else if (msg.type === "deleted") { if (state.jobs.delete(msg.id)) emit("jobs"); }
    else if (msg.type === "job") {
      const before = state.jobs.get(msg.job.id);
      state.jobs.set(msg.job.id, msg.job);
      emit("jobs");
      if (before?.state === "running" && msg.job.state !== "running") emit({ finished: msg.job });
      if ((before?.state === "queued") !== (msg.job.state === "queued")) api.waiting().catch(() => {}); // "Waiting #n" follows the server's order
      if (msg.job.kind === "avatar" && before?.state !== msg.job.state) api.avatars().catch(() => {}); // drawn, failed or stopped
    } else if (msg.type === "history") {
      state.history = msg.items;
      state.system = msg.items.at(-1) || null;
      emit("system");
    } else if (msg.type === "system") {
      if (msg.downloading && !state.models.some((m) => m.status.state === "downloading")) api.models().catch(() => {}); // started elsewhere: the poll below takes over
      state.system = msg;
      state.history.push(msg);
      if (state.history.length > 180) state.history.shift();
      emit("system");
    }
  };
  ws.onclose = () => { clearInterval(watch); setTimeout(connect, 1000); };
}

// Model downloads report progress through /api/models; poll while one is running.
setInterval(() => {
  if (state.models.some((m) => m.status.state === "downloading")) api.models();
}, 1500);

export async function boot() {
  state.brand = await fetch("brand/brand.json").then(r => r.json());
  state.features = await fetch("brand/features.json").then(r => r.json());  // App Store-restricted switches
  document.title = state.brand.name;
  document.getElementById("brandName").textContent = state.brand.name;
  await Promise.all([api.models(), api.jobs(), api.settings(), api.updates(), api.avatars()]);
  setInterval(() => api.updates().catch(() => {}), 30 * 60 * 1000); // the server checks on its own; this picks up its results
  connect();
}
