// Avatars: a person made once (from a description, or from your photos) and reused in Image and Video.

import { api, state, subscribe } from "../store.js";
import { dropZone, h, pct, toast } from "../ui.js";
import { useAvatarInImage } from "./image.js";
import { useAvatarInVideo } from "./video.js";

// kept across tab switches; detection/people: who is in the photos (POST /api/avatars/detect), person: the one picked
const form = { name: "", description: "", from: "describe", photos: [], detection: null, people: null, person: null, finding: false };

// Finds the people in the photos, so you can say which one is the avatar (one person found: picked for you).
async function findPeople(rebuild) {
  const photos = form.photos.filter(Boolean);
  Object.assign(form, { detection: null, people: null, person: null, finding: photos.length > 0 });
  rebuild();
  if (!photos.length) return;
  try {
    const found = await api.detectPeople(photos);
    if (photos.join() !== form.photos.filter(Boolean).join()) return; // the photos changed meanwhile
    Object.assign(form, { detection: found.detection, people: found.people, person: found.people.length === 1 ? found.people[0].id : null });
  } catch (e) { toast(e.message, true); }
  form.finding = false;
  rebuild();
}

export function avatarsView() {
  const make = h("div", { class: "card avatar-new" });
  const cards = h("div", { class: "cards avatars" });
  const open = new Set(); // avatars whose Edit section is open, kept across re-renders

  const buildForm = () => {
    const name = h("input", { type: "text", placeholder: "Mira", maxlength: 60, value: form.name });
    name.oninput = () => (form.name = name.value);
    const desc = h("textarea", { placeholder: "A fictional woman in her early 30s, oval face, olive skin, dark brown wavy shoulder-length hair with a side part, hazel eyes, a small beauty mark under her left eye…" }, form.description);
    desc.oninput = () => (form.description = desc.value);
    const fromPhotos = form.from === "photos";
    const go = h("button", { class: "btn primary", disabled: fromPhotos && !form.person }, fromPhotos ? "Draw this person" : "Create avatar");
    go.onclick = async () => {
      go.disabled = true;
      try {
        if (fromPhotos) {
          await api.createAvatar({ name: form.name, detection: form.detection, person: form.person });
          Object.assign(form, { name: "", person: null }); // the photos stay: Choose another person picks again from them
          toast("Drawing them: portrait, side view, full body. Check the result below.");
        } else {
          await api.createAvatar({ name: form.name, description: form.description });
          Object.assign(form, { name: "", description: "" });
          toast("Drawing the avatar: portrait, side view, full body");
        }
        buildForm();
      } catch (e) {
        toast(e.message, true);
        if (/expired/.test(e.message)) findPeople(buildForm);
      } finally { go.disabled = fromPhotos && !form.person; }
    };
    const people = form.people && h("div", { class: "field" },
      h("label", {}, form.people.length > 1 ? "Which one is the avatar?" : "Found one person", h("output", {}, `${form.people.length} ${form.people.length === 1 ? "person" : "people"}`)),
      h("div", { class: "people" }, form.people.map((p) => h("button", { class: `person${form.person === p.id ? " on" : ""}`, title: `In ${p.photos} of the photos`,
        onclick: () => { form.person = p.id; buildForm(); } }, h("img", { src: `/uploads/${p.face}`, alt: "" }), p.photos > 1 && h("small", {}, `${p.photos} photos`)))));
    const slots = [...form.photos.filter(Boolean), null].slice(0, 4); // one empty slot after the photos, up to four
    make.replaceChildren(...[
      h("h3", {}, "New avatar"),
      h("div", { class: "chips" }, [["describe", "Describe a person"], ["photos", "Use photos"]].map(([k, label]) =>
        h("button", { class: `chip${form.from === k ? " on" : ""}`, onclick: () => { form.from = k; buildForm(); } }, label))),
      h("div", { class: "field" }, h("label", {}, "Name"), name),
      form.from === "describe"
        ? h("div", { class: "field" }, h("label", {}, "What they look like", h("output", {}, "age, face, hair, eyes, marks")), desc)
        : h("div", { class: "field" }, h("label", {}, "Photos", h("output", {}, "1–4 photos; with several people you pick one")),
          h("div", { class: "photo-slots" }, slots.map((n, i) => dropZone({ label: `Photo ${i + 1}`, hint: i ? "More of the same person (optional)" : "The face clear",
            value: n, onChange: (v) => { form.photos[i] = v; form.photos = form.photos.filter(Boolean); findPeople(buildForm); } })))),
      fromPhotos && form.finding && h("p", { class: "sub" }, "Finding the people…"),
      fromPhotos && people,
      h("p", { class: "sub" }, form.from === "describe"
        ? "Draws a front portrait, a side view and a full body (a minute or two). Every picture of this avatar starts from them."
        : "The person you pick is cut out of the photo and drawn as a portrait, a side view and a full body. You check them before the avatar is saved. Use only fictional people or people who agreed to it."),
      h("div", { class: "actions" }, go),
    ].filter(Boolean)); // replaceChildren would print false as text
  };

  const card = (a) => {
    const job = a.job && state.jobs.get(a.job);
    const busy = a.state === "creating";
    const draft = a.state === "draft"; // drawn from your photo: check it, then Accept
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
      h("div", { class: "refs" }, a.urls.length ? (a.job || !a.face_url ? a.urls : [a.face_url]).map((u, i) => h("figure", {}, h("img", { src: u, alt: "", loading: "lazy" }),
          a.likeness?.[i] != null && h("figcaption", { title: "Face match with the person in your photos (above 0.5: the same person)" }, a.likeness[i].toFixed(2))))
        : (job?.outputs || []).map((o) => h("img", { src: `/outputs/${o}`, alt: "" }))),
      h("h3", {}, rename, busy && h("span", { class: "tag warn" }, "Drawing"), draft && h("span", { class: "tag warn" }, "Check me"), a.state === "error" && h("span", { class: "tag err" }, "Failed")),
      draft && h("p", { class: "sub" }, "Drawn from your photo. Is this the person?"),
      busy && job && h("div", {}, h("small", { class: "sub" }, job.state === "queued" ? "Waiting in queue" : job.stage || "Starting"),
        h("div", { class: "bar" }, h("i", { style: `width:${pct(job.progress)}` }))),
      a.error && h("p", { class: "err-text" }, a.error),
      a.state === "ready" && !a.has_embedding && h("p", { class: "sub" }, state.models.find((m) => m.id === "facefusion")?.status.state === "installed"
        ? "No clear face found in the references: likeness can't be measured or locked." : "Install FaceFusion (Models) to lock the face and measure the likeness."),
      a.description && !draft && h("details", { open: open.has(a.id), ontoggle: (e) => (e.target.open ? open.add(a.id) : open.delete(a.id)) }, h("summary", {}, "Edit"), h("div", { class: "field" },
        h("label", {}, "Description"), desc,
        h("button", { class: "btn", disabled: busy, title: "Draw the portrait, side view and full body again from this description",
          onclick: () => api.drawAvatar(a.id, { description: desc.value }).then(() => toast("Drawing again…"), (e) => toast(e.message, true)) }, "Redraw"))),
      h("div", { class: "actions" }, ...(draft ? [
        h("button", { class: "btn primary", onclick: () => api.acceptAvatar(a.id).then(() => toast(`${a.name} is ready`), (e) => toast(e.message, true)) }, "Accept"),
        h("button", { class: "btn", title: "Draw them again from the same photo", onclick: () => api.drawAvatar(a.id).then(() => toast("Drawing again…"), (e) => toast(e.message, true)) }, "Try again"),
        h("button", { class: "btn", title: "Drop this one and pick someone else in your photos", onclick: async () => {
          try { await api.deleteAvatar(a.id); } catch (e) { return toast(e.message, true); }
          form.from = "photos";
          if (!form.people) await findPeople(buildForm); else buildForm();
          make.scrollIntoView({ behavior: "smooth" });
        } }, "Choose another person"),
      ] : [
        h("button", { class: "btn primary", disabled: a.state !== "ready", onclick: () => useAvatarInImage(a.id) }, "Use in Image"),
        h("button", { class: "btn", disabled: a.state !== "ready", onclick: () => useAvatarInVideo(a.id) }, "Use in Video"),
        busy && job && h("button", { class: "btn", onclick: () => api.cancel(job.id) }, "Cancel"),
        h("span", { style: "flex:1" }), del])));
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
