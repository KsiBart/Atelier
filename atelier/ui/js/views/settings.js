// Settings screen. Each control saves on change; folder and port changes ask for a restart.

import { api, state, subscribe } from "../store.js";
import { h, toast } from "../ui.js";

const LABELS = {
  bf16: "Full (bf16)", 8: "8-bit", 4: "4-bit", coreml: "Neural Engine + GPU", cpu: "CPU",
  system: "System", dark: "Dark", light: "Light", graphs: "Graphs", dashboard: "Dashboard",
  image: "Image", video: "Video", faceswap: "Face Swap", gallery: "Gallery", monitor: "Monitor",
};

async function save(values) {
  try {
    await api.saveSettings(values);
    toast("Saved");
  } catch (e) {
    toast(e.message, true);
    await api.settings(); // put the controls back to the stored value
  }
}

const row = (name, hint, ...ctl) =>
  h("div", { class: "setting" }, h("div", {}, h("div", { class: "name" }, name), hint && h("div", { class: "hint" }, hint)), h("div", { class: "ctl" }, ctl));

// "Auto" while a key follows the hardware tier; "Custom" with a way back once the user changed it.
function autoTag(key) {
  if (!(key in state.settings.tier.recommended)) return null;
  return state.settings.overridden.includes(key)
    ? h("button", { class: "tag warn", title: "Go back to the value picked for this Mac", onclick: () => save({ [key]: null }) }, "Custom · reset")
    : h("span", { class: "tag ok", title: `Picked for ${state.settings.tier.name} tier` }, "Auto");
}

const tuned = (name, hint, key, ctl) => row(h("span", {}, name, " ", autoTag(key)), hint, ctl);

function toggle(key) {
  const input = h("input", { type: "checkbox", checked: state.settings.values[key] });
  input.onchange = () => save({ [key]: input.checked });
  return h("label", { class: "switch" }, input, h("i"));
}

function segmented(key) {
  return h("div", { class: "seg" }, state.settings.choices[key].map((v) =>
    h("button", { class: state.settings.values[key] === v ? "on" : "", onclick: () => save({ [key]: v }) }, LABELS[v] ?? v)));
}

function select(key) {
  const el = h("select", {}, state.settings.choices[key].map((v) =>
    h("option", { value: v, selected: state.settings.values[key] === v }, LABELS[v] ?? v.replaceAll("_", " "))));
  el.onchange = () => save({ [key]: el.value });
  return el;
}

function folder(key, title, hint, current) {
  const input = h("input", { type: "text", value: state.settings.values[key], placeholder: `Automatic: ${current}` });
  const commit = () => input.value !== state.settings.values[key] && save({ [key]: input.value.trim() });
  input.onchange = commit;
  return h("div", { class: "setting path" },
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
  return h("div", { class: "card" }, h("h3", {}, "Hugging Face"), body);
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
  else if (a.updating) status = row("Updating…", "Downloading the new version and its packages. Atelier restarts when done.");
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
      row(h("span", {}, `Atelier ${a.latest.version} is available `, h("span", { class: "tag ok" }, "New")),
        a.blocked || `You have ${a.current}. Update downloads it from GitHub and restarts Atelier.`, go),
      a.latest.notes && h("pre", { class: "notes" }, a.latest.notes),
      h("a", { href: a.latest.url, target: "_blank" }, "Release page"));
  } else {
    status = row("Atelier is up to date", a.error || `Version ${a.current}. Last checked ${when}.`, check);
  }
  return h("div", { class: "card" }, h("h3", {}, "Updates"),
    status,
    row("Check for app updates", "On launch and every 6 hours. Nothing downloads until you press Update.", toggle("check_updates")),
    row("Check for model news", "New weights for your models and new releases from their publishers, every 12 hours.", toggle("check_model_updates")));
}

export function settingsView() {
  const root = h("div", { class: "page" });
  const render = () => {
    const s = state.settings;
    const p = s.paths;
    root.replaceChildren(h("div", { class: "settings" },
      h("div", { class: "page-head" }, h("h1", {}, "Settings")),
      p.warning && h("div", { class: "banner" }, p.warning),
      s.restart_needed && h("div", { class: "banner" }, h("span", {}, "Restart Atelier to use the new folders or port. Move existing files between folders in Finder first if you want to keep them."),
        h("button", { class: "btn", onclick: () => api.restart().then(() => setTimeout(() => location.reload(), 2500)).catch((e) => toast(e.message, true)) }, "Restart now")),

      h("div", { class: "card" }, h("h3", {}, "Storage"),
        folder("models_dir", "Models folder", "Model weights and engines (FaceFusion). Tens to hundreds of GB: use a fast drive.", p.models),
        folder("data_dir", "Data folder", "Your outputs, uploads, history and logs.", p.data)),

      h("div", { class: "card" }, h("h3", {}, "Performance"),
        row("This Mac", `${s.tier.chip} · ${s.tier.ram_gb} GB unified memory · ${s.tier.name} tier. Settings marked Auto are tuned for the best quality this Mac can run.`,
          s.overridden.some((k) => k in s.tier.recommended) &&
            h("button", { class: "btn", onclick: () => save(Object.fromEntries(Object.keys(s.tier.recommended).map((k) => [k, null]))) }, "Use recommended")),
        tuned("Keep models loaded", "Start the next job instantly. Off: switching between image, video and face swap frees the previous model.", "keep_models_loaded", toggle("keep_models_loaded")),
        tuned("Image model precision", "Full is best quality. 8-bit and 4-bit use less memory.", "image_precision", segmented("image_precision")),
        tuned("Video memory saver", "Moves idle parts of the video model off the GPU. Slower, needs far less memory.", "video_cpu_offload", toggle("video_cpu_offload")),
        row("Face swap runs on", null, segmented("face_swap_execution")),
        row("Face swap model", "HyperSwap gives the most natural results; inswapper is the classic. Downloads on first use.", select("face_swap_model"))),

      hfCard(),

      h("div", { class: "card" }, h("h3", {}, "App"),
        row("Appearance", null, segmented("theme")),
        row("Open on", null, select("start_view")),
        row("Monitor layout", null, segmented("monitor_layout")),
        row("Port", "0 picks a free port each launch. The server only listens on this Mac.", (() => {
          const el = h("input", { type: "number", min: 0, max: 65535, value: s.values.port });
          el.onchange = () => save({ port: Number(el.value) });
          return el;
        })())),

      updatesCard(),

      h("div", { class: "card" }, h("h3", {}, "About"),
        row(`Atelier ${state.updates?.app?.current ?? ""}`, h("span", {}, "Settings file: ", p.settings), h("button", { class: "btn", onclick: () => api.open("logs") }, "Open logs"),
          h("a", { class: "btn", href: "https://github.com/KsiBart/Atelier", target: "_blank" }, "GitHub")))));
  };
  const off = subscribe((w) => (w === "settings" || w === "updates") && render());
  render();
  root.cleanup = off;
  return root;
}
