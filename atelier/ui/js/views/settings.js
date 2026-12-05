// Settings screen. Each control saves on change; folder and port changes ask for a restart.

import { api, brandName, state, subscribe } from "../store.js";
import { h, toast } from "../ui.js";
import { button } from "../kit.js";

const LABELS = {
  bf16: "Full", 8: "8-bit", 4: "4-bit", coreml: "Neural Engine", cpu: "CPU",
  system: "System", dark: "Dark", light: "Light",
  image: "Image", video: "Video", faceswap: "Face Swap", gallery: "Gallery", monitor: "Monitor",
  hyperswap_1a_256: "HyperSwap 1a · 256 px", hyperswap_1b_256: "HyperSwap 1b · 256 px", hyperswap_1c_256: "HyperSwap 1c · 256 px",
  inswapper_128: "inswapper · 128 px", inswapper_128_fp16: "inswapper · 128 px, half precision",
  simswap_unofficial_512: "SimSwap · 512 px", simswap_256: "SimSwap · 256 px", ghost_3_256: "Ghost 3 · 256 px",
  uniface_256: "UniFace · 256 px", blendswap_256: "BlendSwap · 256 px",
};
const label = (v) => LABELS[v] ?? String(v).replaceAll("_", " ");

async function save(values) {
  try {
    await api.saveSettings(values);
    toast("Saved");
  } catch (e) {
    toast(e.message, true);
    await api.settings(); // put the controls back to the stored value
  }
}

// One list per topic (as in macOS System Settings): an optional heading, then rows with the text left and the
// controls in one 290 px column next to it. Controls carry data-fk so focus comes back to them after a re-render.
const group = (title, ...rows) => [title && h("h3", { class: "set-gh" }, title), h("div", { class: "set-group" }, rows)];
const row = (name, hint, ...ctl) =>
  h("div", { class: "set-row" }, h("div", {}, h("div", { class: "name" }, name), hint && h("div", { class: "hint" }, hint)), h("div", { class: "ctl" }, ctl));
const fullRow = (...children) => h("div", { class: "set-row full sub" }, children);

// Keys that follow this Mac unless the user changed them: a quiet "Auto" tag, or "Custom" with a full-size way back
const autoKeys = () => [...Object.keys(state.settings.tier.recommended), "parallel_jobs"];
const custom = (key) => state.settings.overridden.includes(key);
const autoTag = (key) => custom(key) ? h("span", { class: "set-tag custom" }, "Custom") : h("span", { class: "set-tag", title: "Picked for this Mac" }, "Auto");
const resetLink = (key) => custom(key) && h("button", { class: "set-link", "data-fk": `reset-${key}`, onclick: () => save({ [key]: null }) }, "Reset to Auto");
const tuned = (name, hint, key, ctl) => row(h("span", {}, name, " ", autoTag(key)), hint, resetLink(key), ctl);

function toggle(key, name) {
  const input = h("input", { type: "checkbox", role: "switch", checked: state.settings.values[key], "aria-label": name, "data-fk": key });
  input.onchange = () => save({ [key]: input.checked });
  return h("label", { class: "switch" }, input, h("i"));
}

// A radio group: one tab stop, arrows pick the next value (as macOS segmented controls do)
function segmented(key, name, values = state.settings.choices[key], { disabled = () => false, title = () => null, text = label } = {}) {
  const cur = state.settings.values[key];
  const pick = (v) => v !== state.settings.values[key] && save({ [key]: v });
  const btns = values.map((v) => h("button", {
    type: "button", role: "radio", class: cur === v ? "on" : "", "aria-checked": String(cur === v), tabindex: cur === v ? 0 : -1,
    disabled: disabled(v), title: title(v), "data-fk": cur === v ? key : null, onclick: () => pick(v) }, text(v)));
  const seg = h("div", { class: "seg", role: "radiogroup", "aria-label": name }, btns);
  seg.onkeydown = (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const ok = values.filter((v) => !disabled(v));
    pick(ok[(ok.indexOf(cur) + step + ok.length) % ok.length]);
  };
  return seg;
}

function select(key, name) {
  const el = h("select", { "aria-label": name, "data-fk": key }, state.settings.choices[key].map((v) =>
    h("option", { value: v, selected: state.settings.values[key] === v }, label(v))));
  el.onchange = () => save({ [key]: el.value });
  return el;
}

function folder(key, title, hint, current) {
  const input = h("input", { type: "text", value: state.settings.values[key], placeholder: `Automatic: ${current}` });
  const commit = () => input.value !== state.settings.values[key] && save({ [key]: input.value.trim() });
  input.onchange = commit;
  return h("div", { class: "set-row full" },
    h("div", {}, h("div", { class: "name" }, title), h("div", { class: "hint" }, hint)),
    h("div", { class: "ctl" }, input,
      state.settings.can_pick_folder && h("button", { class: "btn", onclick: async () => {
        const path = await api.pickFolder().catch((e) => toast(e.message, true));
        if (path) { input.value = path; commit(); }
      } }, "Choose…"),
      h("button", { class: "btn", title: "Use the automatic location", onclick: () => { input.value = ""; commit(); } }, "Reset"),
      h("button", { class: "btn", onclick: () => api.open(key === "models_dir" ? "models" : "data") }, "Show")));
}

function hfCard() {
  const body = h("div", {}, row("Account", "Checking…"));
  const render = (user) => {
    if (user) {
      body.replaceChildren(row("Signed in", `As ${user}. Gated models such as LTX-2.5 download with this account.`,
        h("button", { class: "btn", onclick: async () => render((await api.hfLogout()).user) }, "Sign out")));
      return;
    }
    const token = h("input", { type: "password", placeholder: "hf_…", autocomplete: "off" });
    const go = h("button", { class: "btn", onclick: async () => {
      try { render((await api.hfLogin(token.value)).user); toast("Signed in to Hugging Face"); }
      catch (e) { toast(e.message, true); }
    } }, "Sign in");
    body.replaceChildren(row("Access token",
      h("span", {}, "Needed only for gated models. Create a read token at ", h("a", { href: "https://huggingface.co/settings/tokens", target: "_blank" }, "huggingface.co/settings/tokens"), "."),
      token, go));
  };
  api.hf().then((r) => render(r.user)).catch(() => render(null)); // network call: never block the page on it
  return h("div", { class: "set-group" }, h("h3", {}, "Hugging Face"), body);
}

function updatesCard() {
  const a = state.updates?.app;
  const when = a?.checked ? new Date(a.checked * 1000).toLocaleString() : "never";
  const check = h("button", { class: "btn", onclick: async (e) => {
    e.target.disabled = true; e.target.textContent = "Checking…";
    await api.checkUpdates().catch((err) => toast(err.message, true));
  } }, "Check now");
  let status;
  if (!a) status = row("App updates", "Not checked yet.", check);
  else if (a.updating) status = row("Updating…", `Downloading the new version and its packages. ${brandName()} restarts when done.`);
  else if (a.available) {
    const go = h("button", { class: "btn primary", disabled: !!a.blocked, onclick: async () => {
      go.disabled = true; go.textContent = "Updating…";
      try {
        await api.applyUpdate();
        toast("Updated. Restarting…");
        setTimeout(() => location.reload(), 6000);
      } catch (err) { toast(err.message, true); go.disabled = false; go.textContent = `Update to ${a.latest.version}`; }
    } }, `Update to ${a.latest.version}`);
    status = h("div", {},
      row(h("span", {}, `${brandName()} ${a.latest.version} is available `, h("span", { class: "tag ok" }, "New")),
        a.blocked || `You have ${a.current}. Update downloads it from GitHub and restarts ${brandName()}.`, go),
      a.latest.notes && h("pre", { class: "notes" }, a.latest.notes),
      h("a", { href: a.latest.url, target: "_blank" }, "Release page"));
  } else {
    status = row(`${brandName()} is up to date`, a.error || `Version ${a.current}. Last checked ${when}.`, check);
  }
  return h("div", { class: "set-group" },
    status,
    row("Check for app updates", "On launch and every 6 hours. Nothing downloads until you press Update.", toggle("check_updates", "Check for app updates")),
    row("Check for model news", "New weights for your models and new releases from their publishers, every 12 hours.", toggle("check_model_updates", "Check for model news")));
}

// Off by default: the server then answers this Mac only. On, the iPhone app (and anything on the Wi-Fi) can generate,
// watch and manage results, never change settings; with an access key set, only devices that know it.
function networkCard() {
  const s = state.settings;
  const key = h("input", { type: "text", value: s.values.access_key, placeholder: "No key: anyone on this Wi-Fi", spellcheck: false });
  key.onchange = () => save({ access_key: key.value.trim() });
  const generate = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    save({ access_key: btoa(String.fromCharCode(...bytes)).replace(/[+/=]/g, "") });
  };
  return h("div", { class: "set-group" },
    row("Share on local network", `Lets the ${brandName()} iPhone app on your Wi-Fi generate, watch and manage results. Settings stay on this Mac. Applies after a restart.`, toggle("share_on_network", "Share on local network")),
    s.network?.sharing && s.network.url && row("Address", "The iPhone app finds this Mac on its own; type this only if it does not.", h("code", {}, s.network.url)),
    h("div", { class: "set-row full" },
      h("div", {}, h("div", { class: "name" }, "Access key"), h("div", { class: "hint" }, "Optional. When set, other devices must enter it. This Mac and agents on it never need it.")),
      h("div", { class: "ctl" }, key,
        h("button", { class: "btn", onclick: generate }, "Generate"),
        s.values.access_key && h("button", { class: "btn", onclick: () => save({ access_key: "" }) }, "Clear"))));
}

const SECTIONS = [
  ["storage", "Storage", () => "Where models and your results live."],
  ["performance", "Performance", (s) => `${s.tier.chip} · ${s.tier.ram_gb} GB unified memory. Settings marked Auto are picked for this Mac.`],
  ["network", "Network", () => "The iPhone app on your Wi-Fi, and the account gated model downloads use."],
  ["appearance", "Appearance", () => "How the app looks and where it opens."],
  ["updates", "Updates", () => "New versions of the app and news about its models."],
  ["logs", "Logs", () => "What the app did and why it stopped, kept 14 days on this Mac. No prompts or pictures; nothing is sent anywhere."],
];
let section = "storage"; // the section shown, kept while the app runs
let whyOpen = false; // "Why up to 3 on this Mac" stays open across re-renders
const SEARCH_ICON = '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/></svg>';

// Each section's rows (the same controls as before, grouped by the index on the left)
function sectionBody(id) {
  const s = state.settings;
  const p = s.paths;
  switch (id) {
    case "storage": return [h("div", { class: "set-group" },
      folder("models_dir", "Models folder", "Model weights and engines (FaceFusion). Tens to hundreds of GB: use a fast drive.", p.models),
      folder("data_dir", "Data folder", "Your outputs, uploads, history and logs.", p.data))];
    case "performance": {
      const e = s.parallel;
      const differs = autoKeys().filter(custom).length;
      return [
        differs > 0 && h("div", { class: "banner" }, h("span", {}, `${differs} setting${differs > 1 ? "s differ" : " differs"} from what is picked for this Mac.`),
          button("secondary", "Use recommended", { onClick: () => save(Object.fromEntries(autoKeys().map((k) => [k, null]))) })),
        ...group("Memory",
          tuned("Keep models loaded", "The next job starts instantly. Off frees memory when you switch between image, video and face swap.", "keep_models_loaded", toggle("keep_models_loaded", "Keep models loaded")),
          tuned("Image model precision", "Full is best quality; 8-bit and 4-bit use less memory.", "image_precision", segmented("image_precision", "Image model precision")),
          tuned("Video memory saver", "Moves idle parts of the video model off the GPU. Slower, needs far less memory.", "video_cpu_offload", toggle("video_cpu_offload", "Video memory saver"))),
        ...group("Jobs",
          tuned("Jobs at once", h("span", {}, "1 runs jobs one after another. 2 or 3 let image, video and face swap overlap; each runs slower.",
            h("details", { class: "set-why", open: whyOpen, ontoggle: (ev) => (whyOpen = ev.target.open) }, h("summary", {}, e.max > 1 ? `Why up to ${e.max} on this Mac` : "Why only 1 on this Mac"),
              h("span", {}, `${e.usable_gb} GB of memory is free for jobs after macOS's share. At its peak video uses about ${e.peaks_gb.video} GB, ` +
                `image ${e.peaks_gb.image} GB and face swap ${e.peaks_gb["face swap"]} GB; two of the same kind never run together. ${e.cpu_cores} CPU cores.`))),
          "parallel_jobs", segmented("parallel_jobs", "Jobs at once", [1, 2, 3], { disabled: (n) => n > e.max, title: (n) => n > e.max ? "More than this Mac's memory holds" : null, text: String }))),
        ...group("Face swap",
          row("Runs on", "Neural Engine is about 3× faster. With “Enhance face detail” on, the CPU is used instead.", segmented("face_swap_execution", "Face swap runs on")),
          row("Model", "HyperSwap looks most natural; inswapper is the classic. Downloads on first use.", select("face_swap_model", "Face swap model"))),
      ];
    }
    case "network": return [networkCard(), h("div", { class: "set-group" }, h("h3", {}, "App address"),
      row("Port", "0 picks the first free port from 7860, so each copy of the app keeps its own.", (() => {
        const el = h("input", { type: "number", min: 0, max: 65535, value: s.values.port, "aria-label": "Port" });
        el.onchange = () => save({ port: Number(el.value) });
        return el;
      })())), hfCard()];
    case "appearance": return group(null,
      row("Theme", "Dark, light, or follow macOS.", segmented("theme", "Theme")),
      row("Open on", "The screen the app shows when it starts.", select("start_view", "Open on")),
      row("Example prompts", "Your own entries for the Examples menu on Image and Video, listed before the built-in ones.",
        button("secondary", "Show in Finder", { onClick: () => api.open("prompts") })));
    case "updates": return [updatesCard(), h("div", { class: "set-group" }, h("h3", {}, "About"),
      row(`${brandName()} ${state.updates?.app?.current ?? ""}`, h("span", {}, "Settings file: ", p.settings),
        h("a", { class: "btn", href: `https://github.com/${state.brand.repo}`, target: "_blank" }, "GitHub")))];
    case "logs": return [h("div", { class: "set-group" },
      row("Logs folder", "Runs, jobs and errors, one file a day, plus a crash log. Open it to send a log with a bug report.",
        h("button", { class: "btn", onclick: () => api.open("logs") }, "Open logs folder")))];
  }
}

export function settingsView() {
  const search = h("input", { type: "search", placeholder: "Search settings", "aria-label": "Search settings" });
  const none = h("p", { class: "settings-none", role: "status" });
  const links = new Map(SECTIONS.map(([id, label]) => [id, h("button", { class: "settings-link", onclick: () => { search.value = ""; none.textContent = ""; show(id); } }, label)]));
  const body = h("div", { class: "settings-body" });
  const root = h("div", { class: "settings-layout" },
    h("nav", { class: "settings-index", "aria-label": "Settings sections" },
      h("h1", {}, "Settings"),
      h("label", { class: "search" }, h("span", { html: SEARCH_ICON }), search), none,
      [...links.values()]),
    body);
  const panes = new Map();
  const render = () => {
    const s = state.settings;
    const p = s.paths;
    panes.clear();
    for (const [id, label, sub] of SECTIONS)
      panes.set(id, h("section", { class: "settings-pane", "aria-label": label, hidden: id !== section },
        h("h2", {}, label), h("p", { class: "sub" }, sub(s)), sectionBody(id)));
    body.replaceChildren(...[
      p.warning && h("div", { class: "banner" }, p.warning),
      s.restart_needed && h("div", { class: "banner" }, h("span", {}, `Restart ${brandName()} to apply the new folders, port or network sharing. Move existing files between folders in Finder first if you want to keep them.`),
        h("button", { class: "btn", onclick: () => api.restart().then(() => setTimeout(() => location.reload(), 2500)).catch((e) => toast(e.message, true)) }, "Restart now")),
      ...panes.values()].filter(Boolean)); // replaceChildren would print false as text
    badges();
  };
  const show = (id) => {
    section = id;
    panes.forEach((el, k) => (el.hidden = k !== id));
    links.forEach((a, k) => { a.classList.toggle("on", k === id); a.toggleAttribute("aria-current", k === id); });
    body.scrollTop = 0;
  };
  const badges = () => {
    const n = state.updates?.app?.available ? 1 : 0;
    const a = links.get("updates");
    a.replaceChildren("Updates", n ? h("span", { class: "tag new" }, `${n} new`) : "");
  };
  // Search: the first row whose name or hint matches opens its section, scrolls into view and lights up; Enter goes to the next
  let hits = [], at = 0;
  const jump = () => {
    const row = hits[at];
    if (!row) return;
    show([...panes].find(([, el]) => el.contains(row))[0]);
    document.querySelectorAll(".set-row.hit").forEach((el) => el.classList.remove("hit"));
    row.classList.add("hit");
    row.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  search.oninput = () => {
    const q = search.value.trim().toLowerCase();
    document.querySelectorAll(".set-row.hit").forEach((el) => el.classList.remove("hit"));
    hits = q ? [...body.querySelectorAll(".set-row:not(.sub)")].filter((el) => el.textContent.toLowerCase().includes(q) || [...panes.values()].some((p) => p.contains(el) && p.getAttribute("aria-label").toLowerCase().includes(q))) : [];
    at = 0;
    none.textContent = q && !hits.length ? "No setting matches." : q && hits.length > 1 ? `${hits.length} matches · Enter for the next` : "";
    jump();
  };
  search.onkeydown = (e) => { if (e.key === "Enter" && hits.length) { at = (at + 1) % hits.length; jump(); } };
  const off = subscribe((w) => {
    if (w === "settings" || w === "updates") {
      const keep = body.scrollTop, fk = document.activeElement?.dataset?.fk;
      render();
      body.scrollTop = keep;
      if (fk) body.querySelector(`[data-fk="${fk}"]`)?.focus(); // the control the user was on, re-built
    }
  });
  render();
  show(section);
  root.cleanup = off;
  return root;
}
