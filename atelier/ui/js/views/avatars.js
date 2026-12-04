// Avatars: a person made once (from a description, or from your photos) and reused in Image and Video.

import { api, state, subscribe } from "../store.js";
import { dropZone, h, pct, toast } from "../ui.js";
import { useAvatarInImage } from "./image.js";
import { useAvatarInVideo } from "./video.js";

const form = { name: "", description: "", from: "describe", photos: [] }; // kept across tab switches

export function avatarsView() {
  const make = h("div", { class: "card avatar-new" });
  const cards = h("div", { class: "cards avatars" });
  const open = new Set(); // avatars whose Edit section is open, kept across re-renders

  const buildForm = () => {
    const name = h("input", { type: "text", placeholder: "Mira", maxlength: 60, value: form.name });
    name.oninput = () => (form.name = name.value);
    const desc = h("textarea", { placeholder: "A fictional woman in her early 30s, oval face, olive skin, dark brown wavy shoulder-length hair with a side part, hazel eyes, a small beauty mark under her left eye…" }, form.description);
    desc.oninput = () => (form.description = desc.value);
    const go = h("button", { class: "btn primary" }, form.from === "describe" ? "Create avatar" : "Create from photos");
    go.onclick = async () => {
      go.disabled = true;
      try {
        const photos = form.photos.filter(Boolean);
        await api.createAvatar(form.from === "describe" ? { name: form.name, description: form.description } : { name: form.name, photos, description: form.description });
        Object.assign(form, { name: "", description: "", photos: [] });
        toast(form.from === "describe" ? "Drawing the avatar: portrait, side view, full body" : "Avatar ready");
        buildForm();
      } catch (e) { toast(e.message, true); } finally { go.disabled = false; }
    };
    const slots = [...form.photos.filter(Boolean), null].slice(0, 4); // one empty slot after the photos, up to four
    make.replaceChildren(...[
      h("h3", {}, "New avatar"),
      h("div", { class: "chips" }, [["describe", "Describe a person"], ["photos", "Use photos"]].map(([k, label]) =>
        h("button", { class: `chip${form.from === k ? " on" : ""}`, onclick: () => { form.from = k; buildForm(); } }, label))),
      h("div", { class: "field" }, h("label", {}, "Name"), name),
      form.from === "describe"
        ? h("div", { class: "field" }, h("label", {}, "What they look like", h("output", {}, "age, face, hair, eyes, marks")), desc)
        : h("div", { class: "field" }, h("label", {}, "Photos", h("output", {}, "1–4 photos of one person alone, the face clear; fictional or someone who agreed")),
          h("div", { class: "photo-slots" }, slots.map((n, i) => dropZone({ label: `Photo ${i + 1}`, hint: i ? "Another angle (optional)" : "A clear, front-facing photo",
            value: n, onChange: (v) => { form.photos[i] = v; form.photos = form.photos.filter(Boolean); buildForm(); } })))),
      h("p", { class: "sub" }, form.from === "describe"
        ? "Draws a front portrait, a side view and a full body (a minute or two). Every picture of this avatar starts from them."
        : "Your photos become the avatar as they are. Use only fictional people or people who agreed to it."),
      h("div", { class: "actions" }, go),
    ]);
  };

  const card = (a) => {
    const job = a.job && state.jobs.get(a.job);
    const busy = a.state === "creating";
    const rename = h("input", { type: "text", value: a.name, maxlength: 60, class: "avatar-name", title: "Rename" });
    rename.onchange = () => api.patchAvatar(a.id, { name: rename.value }).catch((e) => toast(e.message, true));
    const desc = h("textarea", {}, a.description || "");
    let armed;
    const del = h("button", { class: "btn danger", onclick: async () => {
      if (!armed) { del.textContent = "Delete?"; armed = setTimeout(() => { armed = null; del.textContent = "Delete"; }, 3000); return; }
      try { await api.deleteAvatar(a.id); } catch (e) { toast(e.message, true); }
    } }, "Delete");
    return h("div", { class: "card" },
      // a drawn avatar shows its three pictures; one made from photos shows the face it found, not the whole photo
      h("div", { class: "refs" }, a.urls.length ? (a.job || !a.face_url ? a.urls : [a.face_url]).map((u) => h("img", { src: u, alt: "", loading: "lazy" }))
        : (job?.outputs || []).map((o) => h("img", { src: `/outputs/${o}`, alt: "" }))),
      h("h3", {}, rename, busy && h("span", { class: "tag warn" }, "Drawing"), a.state === "error" && h("span", { class: "tag err" }, "Failed")),
      busy && job && h("div", {}, h("small", { class: "sub" }, job.state === "queued" ? "Waiting in queue" : job.stage || "Starting"),
        h("div", { class: "bar" }, h("i", { style: `width:${pct(job.progress)}` }))),
      a.error && h("p", { class: "err-text" }, a.error),
      a.state === "ready" && !a.has_embedding && h("p", { class: "sub" }, state.models.find((m) => m.id === "facefusion")?.status.state === "installed"
        ? "No clear face found in the references: likeness can't be measured or locked." : "Install FaceFusion (Models) to lock the face and measure the likeness."),
      h("details", { open: open.has(a.id), ontoggle: (e) => (e.target.open ? open.add(a.id) : open.delete(a.id)) }, h("summary", {}, "Edit"), h("div", { class: "field" },
        a.description && [h("label", {}, "Description"), desc,
          h("button", { class: "btn", disabled: busy, title: "Draw the portrait, side view and full body again from this description",
            onclick: () => api.drawAvatar(a.id, { description: desc.value }).then(() => toast("Drawing again…"), (e) => toast(e.message, true)) }, "Redraw")],
        h("label", {}, "Replace the references with your photos"),
        dropZone({ label: "A photo", hint: "Replaces the references with this photo", onChange: (n) => n && api.patchAvatar(a.id, { photos: [n] }).then(() => toast("References replaced"), (e) => toast(e.message, true)) }))),
      h("div", { class: "actions" },
        h("button", { class: "btn primary", disabled: a.state !== "ready", onclick: () => useAvatarInImage(a.id) }, "Use in Image"),
        h("button", { class: "btn", disabled: a.state !== "ready", onclick: () => useAvatarInVideo(a.id) }, "Use in Video"),
        busy && job && h("button", { class: "btn", onclick: () => api.cancel(job.id) }, "Cancel"),
        h("span", { style: "flex:1" }), del));
  };

  const render = () => cards.replaceChildren(...(state.avatars.length ? state.avatars.map(card) : [h("p", { class: "sub" }, "No avatars yet.")]));
  // job progress redraws the cards only while one is being drawn, and never under your typing
  const off = subscribe((w) => {
    if (w === "avatars" || (w === "jobs" && state.avatars.some((a) => a.state === "creating") && !cards.contains(document.activeElement))) render();
  });
  buildForm();
  render();
  const root = h("div", { class: "page" },
    h("div", { class: "page-head" }, h("div", {}, h("h1", {}, "Avatars"),
      h("p", { class: "sub", style: "margin:6px 0 0" }, "A person you make once and put in any image or video: the same face every time."))),
    make, cards);
  root.cleanup = off;
  return root;
}
