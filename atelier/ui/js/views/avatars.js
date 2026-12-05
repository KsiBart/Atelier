// Avatars: a person made once (from a description, or from your photos) and reused in Image and Video.

import { api, state, subscribe } from "../store.js";
import { button, icon, rovingFocus } from "../kit.js";
import { h, pct, toast } from "../ui.js";
import { useAvatarInImage } from "./image.js";
import { useAvatarInVideo } from "./video.js";

// kept across sheet openings and tab switches; detection/people: who is in the photos (POST /api/avatars/detect),
// person: the one picked; consent: "fictional, or agreed to be drawn" ticked
const form = { name: "", description: "", from: "describe", photos: [], detection: null, people: null, person: null, finding: false, consent: false };
const MAX_PHOTOS = 4;
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>';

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

// "+ New" on Image / Video, or a draft's "Someone else": Avatars with the New avatar sheet open on that tab
let pending = null, openHere = null;
export function newAvatar(tab = "describe") {
  if (openHere?.isConnected) return openHere.open(tab);
  pending = tab;
  location.hash = "avatars";
}

// New avatar: a sheet (Describe | From photos), Cancel, then "Draw <name> ⌘↩"
function openSheet(tab) {
  if (tab) form.from = tab;
  document.querySelector("dialog.av-sheet")?.remove();
  const dlg = h("dialog", { class: "sheet av-sheet", "aria-labelledby": "av-sheet-title" });
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); }); // Esc
  const go = button("primary", "", { kbd: "⌘↩", cls: "av-go" });
  const ready = () => form.name.trim() && (form.from === "describe" ? form.description.trim() : form.person && form.consent);
  const update = () => {
    const who = form.name.trim() || "avatar";
    go.querySelector("span")?.remove();
    go.prepend(h("span", {}, `Draw ${who}`));
    go.disabled = !ready();
    go.title = go.disabled ? (!form.name.trim() ? "Give the avatar a name" : form.from === "describe" ? "Describe what they look like"
      : !form.person ? "Add photos and pick the person" : "Tick that the person is fictional or agreed to it") : "";
  };
  go.onclick = async () => {
    if (!ready()) return;
    go.disabled = true;
    const photos = form.from === "photos";
    try {
      if (photos) {
        await api.createAvatar({ name: form.name.trim(), detection: form.detection, person: form.person });
        Object.assign(form, { name: "", person: null, consent: false }); // the photos stay: Someone else picks again from them
        toast("Cutting them out of your photos. Check the pictures on the card.");
      } else {
        await api.createAvatar({ name: form.name.trim(), description: form.description });
        Object.assign(form, { name: "", description: "" });
        toast("Drawing the avatar: portrait, side view, full body");
      }
      close();
    } catch (e) {
      toast(e.message, true);
      if (/expired/.test(e.message)) findPeople(render);
      update();
    }
  };
  dlg.onkeydown = (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go.click(); } };

  // the photos: each labelled with who is in it (Person 1, 2…), then "Add photo" (click or drop, up to four)
  const addPhotos = async (files) => {
    const room = MAX_PHOTOS - form.photos.length;
    const take = [...files].filter((f) => f.type.startsWith("image/")).slice(0, room);
    if (!take.length) return;
    adding = true;
    render();
    try {
      for (const f of take) form.photos.push((await api.upload(f)).name);
    } catch (e) { toast(`Upload failed: ${e.message}`, true); }
    adding = false;
    findPeople(render);
  };
  let adding = false;
  const photoRow = () => {
    const labels = (i) => (form.people || []).map((p, k) => (p.in || []).includes(i) && `Person ${k + 1}`).filter(Boolean);
    const tiles = form.photos.map((n, i) => h("figure", { class: "av-photo" }, h("img", { src: `/uploads/${n}`, alt: `Photo ${i + 1}` }),
      labels(i).length > 0 && h("figcaption", { class: "av-badge" }, labels(i).join(" · ")),
      button("secondary", "", { icon: "close", title: `Remove photo ${i + 1}`, compact: true, cls: "av-photo-x", onClick: () => {
        form.photos.splice(i, 1);
        findPeople(render);
      } })));
    const input = h("input", { type: "file", accept: "image/*", multiple: true, hidden: true, onchange: () => addPhotos(input.files) });
    const add = form.photos.length < MAX_PHOTOS && h("button", { type: "button", class: "av-add", disabled: adding, onclick: () => input.click(),
      ondragover: (e) => { e.preventDefault(); add.classList.add("over"); }, ondragleave: () => add.classList.remove("over"),
      ondrop: (e) => { e.preventDefault(); add.classList.remove("over"); addPhotos(e.dataTransfer.files); } },
    icon("plus"), h("span", {}, adding ? "Adding…" : form.photos.length ? "Add photo" : "Add photos"), input);
    return h("div", { class: "av-photos" }, tiles, add);
  };
  const whoRow = () => {
    if (form.finding) return h("p", { class: "av-note", role: "status" }, "Finding the people…");
    if (!form.people) return null;
    const row = h("div", { class: "av-who", role: "group", "aria-label": "Who is the avatar?" }, form.people.map((p, k) => {
      const on = form.person === p.id;
      return h("button", { type: "button", class: `av-person${on ? " on" : ""}`, "aria-pressed": String(on), "data-id": p.id,
        title: `In ${p.photos} of the photos`, onclick: () => { form.person = p.id; render(); dlg.querySelector(`.av-person[data-id="${p.id}"]`)?.focus(); } },
      h("span", { class: "av-face" }, h("img", { src: `/uploads/${p.face}`, alt: "" }), on && h("span", { class: "av-check", html: CHECK })),
      h("b", {}, `Person ${k + 1}`), h("small", {}, `in ${p.photos} ${p.photos === 1 ? "photo" : "photos"}`));
    }));
    queueMicrotask(() => rovingFocus(row, ".av-person"));
    const n = form.people.length;
    return [h("div", { class: "av-lbl" }, h("span", {}, n > 1 ? "Who is the avatar?" : "Found one person"),
      h("small", {}, n > 1 ? `${n} people found · ← → to choose` : "picked for you")), row];
  };

  const render = () => {
    const photos = form.from === "photos";
    const name = h("input", { type: "text", id: "av-name", placeholder: photos ? "Rafael" : "Mira", maxlength: 60, value: form.name, autocomplete: "off" });
    name.oninput = () => { form.name = name.value; update(); };
    const desc = h("textarea", { id: "av-desc", placeholder: "A fictional woman in her early 30s, oval face, olive skin, dark brown wavy shoulder-length hair with a side part, hazel eyes, a small beauty mark under her left eye…" }, form.description);
    desc.oninput = () => { form.description = desc.value; update(); };
    const consent = h("input", { type: "checkbox", checked: form.consent });
    consent.onchange = () => { form.consent = consent.checked; update(); };
    const who = form.name.trim() || "the avatar";
    dlg.replaceChildren(...[
      h("div", { class: "av-sheet-head" }, h("h2", { id: "av-sheet-title" }, "New avatar"),
        h("div", { class: "seg", role: "group", "aria-label": "How to make it" }, [["describe", "Describe"], ["photos", "From photos"]].map(([k, label]) =>
          h("button", { type: "button", class: form.from === k ? "on" : "", "aria-pressed": String(form.from === k),
            onclick: () => { form.from = k; render(); dlg.querySelector(`.seg button[aria-pressed="true"]`)?.focus(); } }, label)))),
      h("div", { class: "field" }, h("label", { for: "av-name" }, "Name"), name),
      photos ? h("div", { class: "field" }, h("div", { class: "av-lbl" }, h("span", {}, "Photos"), h("small", {}, `1–${MAX_PHOTOS} photos · drop more here`)), photoRow())
        : h("div", { class: "field" }, h("label", { for: "av-desc" }, "What they look like", h("output", {}, "age, face, hair, eyes, marks")), desc),
      photos && h("div", { class: "field" }, whoRow()),
      photos && h("label", { class: "av-consent" }, consent, "This person is fictional, or agreed to be drawn"),
      h("p", { class: "av-note" }, photos
        ? `We cut their head out of each photo they are in (about 2 min). You check the pictures before ${who} is saved.`
        : "We draw a portrait, a side view and a full body (about 2 min). Every picture of this avatar starts from them."),
      h("div", { class: "sheet-acts" }, button("secondary", "Cancel", { onClick: close }), go),
    ].filter(Boolean));
    update();
  };
  dlg.render = render;
  document.body.append(dlg);
  render();
  dlg.showModal();
  dlg.querySelector("#av-name")?.focus();
  return dlg;
}

export function avatarsView() {
  const cards = h("div", { class: "cards avatars" });
  const open = new Set(); // avatars whose Edit section is open, kept across re-renders

  const card = (a) => {
    const job = a.job && state.jobs.get(a.job);
    const busy = a.state === "creating";
    const draft = a.state === "draft"; // cut out of your photos: check it, then Accept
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
      draft && h("p", { class: "sub" }, "Cut out of your photos. Is this the person?"),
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
        h("button", { class: "btn", title: "Drop this one and pick someone else in your photos", onclick: async () => {
          try { await api.deleteAvatar(a.id); } catch (e) { return toast(e.message, true); }
          const sheet = openSheet("photos");
          if (!form.people && form.photos.length) findPeople(sheet.render);
        } }, "Choose another person"),
      ] : [
        h("button", { class: "btn primary", disabled: a.state !== "ready", onclick: () => useAvatarInImage(a.id) }, "Use in Image"),
        h("button", { class: "btn", disabled: a.state !== "ready", onclick: () => useAvatarInVideo(a.id) }, "Use in Video"),
        busy && job && button("secondary", "Stop", { icon: "stop", compact: true, onClick: () => api.cancel(job.id).catch((e) => toast(e.message, true)) }),
        h("span", { style: "flex:1" }), del])));
  };

  const render = () => cards.replaceChildren(...(state.avatars.length ? state.avatars.map(card) : [h("p", { class: "sub" }, "No avatars yet.")]));
  // job progress redraws the cards only while one is being drawn, and never under your typing
  const off = subscribe((w) => {
    if (w === "avatars" || (w === "jobs" && state.avatars.some((a) => a.state === "creating") && !cards.contains(document.activeElement))) render();
  });
  render();
  const root = h("div", { class: "page" },
    h("div", { class: "page-head" }, h("div", {}, h("h1", {}, "Avatars"),
      h("p", { class: "sub", style: "margin:6px 0 0" }, "A person you make once and put in any image or video: the same face every time.")),
      button("primary", "New avatar", { icon: "plus", onClick: () => openSheet() })),
    cards);
  root.open = (tab) => openSheet(tab);
  openHere = root;
  if (pending) { const tab = pending; pending = null; queueMicrotask(() => root.isConnected && openSheet(tab)); }
  root.cleanup = () => { off(); document.querySelector("dialog.av-sheet")?.remove(); };
  return root;
}
