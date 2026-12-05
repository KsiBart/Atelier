// Avatars: a person made once (from a description, or from your photos) and reused in Image and Video.

import { api, state, subscribe, teamOf } from "../store.js";
import { button, contextMenu, emptyState, fmt, friendlyError, icon, likeness as inWords, moreMenu, pill, rovingFocus, stopButton } from "../kit.js";
import { h, mediaUrl, pct, toast } from "../ui.js";
import { useAvatarInImage } from "./image.js";
import { useAvatarInVideo } from "./video.js";

// kept across sheet openings and tab switches; detection/people: who is in the photos (POST /api/avatars/detect),
// person: the one picked; consent: "fictional, or agreed to be drawn" ticked
const form = { name: "", description: "", from: "describe", photos: [], detection: null, people: null, person: null, finding: false, consent: false, problem: "" };
const MAX_PHOTOS = 4;
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>';

// Finds the people in the photos, so you can say which one is the avatar (one person found: picked for you).
async function findPeople(rebuild) {
  const photos = form.photos.filter(Boolean);
  Object.assign(form, { detection: null, people: null, person: null, finding: photos.length > 0, problem: "" });
  rebuild();
  if (!photos.length) return;
  try {
    const found = await api.detectPeople(photos);
    if (photos.join() !== form.photos.filter(Boolean).join()) return; // the photos changed meanwhile
    Object.assign(form, { detection: found.detection, people: found.people, person: found.people.length === 1 ? found.people[0].id : null });
  } catch (e) { form.problem = e.message; } // shown in the sheet until the photos change, not a passing toast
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
  const from = document.activeElement;
  const close = () => { dlg.close(); dlg.remove(); (from?.isConnected ? from : document.querySelector(".page-head .bt-primary"))?.focus(); };
  dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); }); // Esc
  const go = button("primary", "Draw avatar", { kbd: "⌘↩" });
  const why = h("p", { class: "make-why av-why", id: "av-why" }); // a disabled Draw says why in words (rule R2)
  go.setAttribute("aria-describedby", "av-why");
  const ready = () => form.name.trim() && (form.from === "describe" ? form.description.trim() : form.person && form.consent);
  const update = () => {
    const who = form.name.trim() || "avatar";
    go.querySelector("span").textContent = `Draw ${who}`;
    go.disabled = !ready();
    go.title = go.disabled ? (!form.name.trim() ? "Give the avatar a name" : form.from === "describe" ? "Describe what they look like"
      : !form.person ? "Add photos and pick the person" : "Tick that the person is fictional or agreed to it") : "";
    why.textContent = go.title;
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
    if (form.problem) return h("p", { class: "av-note", role: "alert" }, form.problem, " ", /FaceFusion/.test(form.problem) && h("a", { href: "#models", onclick: close }, "Open Models"));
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
    if (state.features?.avatar_photos === false) form.from = "describe";
    const photos = form.from === "photos";
    const name = h("input", { type: "text", id: "av-name", placeholder: photos ? "Rafael" : "Mira", maxlength: 60, value: form.name, autocomplete: "off" });
    name.oninput = () => { form.name = name.value; update(); };
    const desc = h("textarea", { id: "av-desc", placeholder: "A fictional woman in her early 30s, oval face, olive skin, dark brown wavy shoulder-length hair with a side part, hazel eyes, a small beauty mark under her left eye…" }, form.description);
    desc.oninput = () => { form.description = desc.value; update(); };
    const consent = h("input", { type: "checkbox", checked: form.consent });
    consent.onchange = () => { form.consent = consent.checked; update(); };
    const who = form.name.trim() || "the avatar";
    const fromPhotos = state.features?.avatar_photos !== false; // switched off in brand/features.json: Describe only
    dlg.replaceChildren(...[
      h("div", { class: "av-sheet-head" }, h("h2", { id: "av-sheet-title" }, "New avatar"),
        fromPhotos && h("div", { class: "seg", role: "group", "aria-label": "How to make it" }, [["describe", "Describe"], ["photos", "From photos"]].map(([k, label]) =>
          h("button", { type: "button", class: form.from === k ? "on" : "", "aria-pressed": String(form.from === k),
            onclick: () => { form.from = k; render(); dlg.querySelector(`.seg button[aria-pressed="true"]`)?.focus(); } }, label)))),
      h("div", { class: "field" }, h("label", { for: "av-name" }, "Name"), name),
      photos ? h("div", { class: "field" }, h("div", { class: "av-lbl" }, h("span", {}, "Photos"), h("small", {}, `1–${MAX_PHOTOS} photos · drop more here`)), photoRow())
        : h("div", { class: "field" }, h("label", { for: "av-desc" }, "What they look like", h("output", {}, "age, face, hair, eyes, marks")), desc),
      photos && (form.finding || form.people || form.problem) && h("div", { class: "field" }, whoRow()),
      photos && h("label", { class: "av-consent" }, consent, "This person is fictional, or agreed to be drawn"),
      h("p", { class: "av-note" }, photos
        ? `We cut their head out of each photo they are in (about 2 min). You check the pictures before ${who} is saved.`
        : "We draw a portrait, a side view and a full body (about 2 min). Every picture of this avatar starts from them."),
      why,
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

// ---- cards ---------------------------------------------------------------------------------------------------
const VIEWS = ["Portrait", "Side view", "Full body"], SHORT = ["Portrait", "Side", "Body"];
const WEAK = 0.6; // a drawn picture below this likeness is flagged (avatars.WEAK)
const REDO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 3-6.2M4 4v4h4"/></svg>';
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const clock = (t) => fmt.date(t);
const ffInstalled = () => state.models.find((m) => m.id === "facefusion")?.status.state === "installed";
const canDraw = (a) => !!a.description || a.source === "photos"; // one from plain photos (no job) cannot be drawn again
const stopped = (a, job) => job?.state === "cancelled" || /^Stopped\b/.test(a.error || "");

// "14 pictures · 2 videos · face lock": what it was used for, from the finished jobs
function usage(a) {
  let pics = 0, vids = 0;
  for (const j of state.jobs.values()) if (j.state === "done" && teamOf(j.params).includes(a.id)) j.kind === "video" ? vids++ : (pics += j.outputs.length);
  return [pics && plural(pics, "picture"), vids && plural(vids, "video")].filter(Boolean).join(" · ") || "Not used yet";
}

// "about 1 min left" from the job's pace so far
function left(job) {
  const p = job.progress || 0;
  if (job.state !== "running" || !job.started || p < 0.03) return "";
  const s = ((Date.now() / 1000 - job.started) * (1 - p)) / p;
  return s < 60 ? "less than a minute left" : `about ${Math.round(s / 60)} min left`;
}

// Portrait large, side view and full body small; while drawing, the view being drawn and the ones still to come
function refs(a, job) {
  const pic = (src, label, score, at) => h("figure", {}, h("img", { src, alt: label ? `${a.name}, ${label.toLowerCase()}` : "", loading: "lazy" }),
    score != null && h("figcaption", { class: `av-badge ${at}${score < WEAK ? " weak" : ""}`, title: inWords(score).title },
      `${label} · `, h("span", { class: `lk lk-${inWords(score).tone}` }, inWords(score).word.toLowerCase())));
  const skel = (text, cls = "") => h("div", { class: `av-skel${cls}` }, text && h("small", {}, text));
  let items;
  if (a.state === "creating") {
    const outs = (job?.outputs || []).map(mediaUrl);
    if (a.source === "photos") items = outs.length ? outs.map((u) => pic(u)) : [skel(job?.state === "queued" ? "Waiting in queue" : job?.stage || "Starting")];
    else {
      const now = Math.min(2, Math.floor((job?.progress || 0) * 3)), part = (job?.progress || 0) * 3 - now;
      items = VIEWS.map((v, k) => outs[k] ? pic(outs[k], v) : skel(job?.state === "queued" ? (k ? "" : "Waiting in queue")
        : k === now ? `${v} · drawing ${pct(Math.max(0, part))}` : k > now ? `${v} · next` : v));
    }
  } else if (!a.urls.length) items = [skel("Not drawn", " mid")];
  else {
    const urls = a.face_url && !a.description && a.source !== "photos" ? [a.face_url] : a.urls.slice(0, 3); // made from plain photos: the face it found
    const label = (i) => (a.source === "photos" ? `Photo ${i + 1}` : SHORT[i] || `Picture ${i + 1}`);
    items = urls.map((u, i) => pic(u, label(i), a.state === "draft" ? a.likeness?.[i] : null, i ? "right" : "left"));
  }
  return h("div", { class: `av-refs n${Math.min(items.length, 3)}` }, items);
}

// Rename in place: ↩ saves, Esc keeps the old name
function rename(el, a) {
  const input = h("input", { type: "text", class: "av-rename", value: a.name, maxlength: 60, "aria-label": "Name" });
  let done = false;
  const finish = (save, keys = true) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (save && name && name !== a.name) api.patchAvatar(a.id, { name }).catch((e) => { toast(e.message, true); input.replaceWith(el); });
    else { input.replaceWith(el); if (keys) el.closest(".av-card")?.querySelector(".bt-icon")?.focus(); }
  };
  input.onkeydown = (e) => { if (e.key === "Enter") finish(true); else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); } };
  input.onblur = () => finish(true, false);
  el.replaceWith(input);
  input.focus();
  input.select();
}

// Edit description: a sheet; Save keeps the pictures, Draw again draws new ones from it
function editDescription(a) {
  const dlg = h("dialog", { class: "sheet av-sheet av-desc", "aria-labelledby": "av-desc-title" });
  const end = () => { dlg.close(); dlg.remove(); };
  const desc = h("textarea", { id: "av-desc-edit" }, a.description || "");
  const act = (draw) => async () => {
    try {
      if (draw) { await api.drawAvatar(a.id, { description: desc.value }); toast(`Drawing ${a.name} again`); }
      else { await api.patchAvatar(a.id, { description: desc.value }); toast("Description saved"); }
      end();
    } catch (e) { toast(e.message, true); }
  };
  dlg.addEventListener("cancel", (e) => { e.preventDefault(); end(); });
  dlg.onkeydown = (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); act(true)(); } };
  dlg.append(h("h2", { id: "av-desc-title" }, `${a.name}: description`),
    h("div", { class: "field" }, h("label", { for: "av-desc-edit" }, "What they look like", h("output", {}, "age, face, hair, eyes, marks")), desc),
    h("p", { class: "av-note" }, "Save keeps the pictures. Draw again draws a new portrait, side view and full body from it (about 2 min)."),
    h("div", { class: "sheet-acts" }, button("secondary", "Cancel", { onClick: end }), button("secondary", "Save", { onClick: act(false) }),
      button("primary", "Draw again", { kbd: "⌘↩", onClick: act(true) })));
  document.body.append(dlg);
  dlg.showModal();
  desc.focus();
}

const fail = (e) => toast(e.message, true);
const drawAgain = (a) => api.drawAvatar(a.id).then(() => toast(`Drawing ${a.name} again`), fail);

function avatarCard(a) {
  const job = a.job && state.jobs.get(a.job);
  const busy = a.state === "creating", draft = a.state === "draft", ready = a.state === "ready";
  const failed = a.state === "error", stop = failed && stopped(a, job);
  const name = h("h3", { class: "av-name", title: a.name }, a.name);
  let meta, side = null, note = null, acts = [];
  if (busy) {
    meta = job?.state === "queued" ? "Waiting in queue" : ["Drawing", job && left(job)].filter(Boolean).join(" · ");
    side = job && stopButton(job, { title: `Stop drawing ${a.name}` });
  } else if (draft) {
    meta = "From your photos · not saved yet";
    side = pill("check", { label: "Needs your check", tone: "warn" });
    const low = (a.likeness || []).map((x, i) => [x, i]).filter(([x]) => x != null && x < WEAK).sort((p, q) => p[0] - q[0])[0];
    note = `Is this the person?${low ? ` ${a.source === "photos" ? `Photo ${low[1] + 1}` : `The ${VIEWS[low[1]]?.toLowerCase() || "picture"}`} looks only partly like them.` : ""}`;
    acts = [
      button("primary", `Keep ${a.name}`, { icon: CHECK, compact: true, title: `Keep ${a.name}`, onClick: () => api.acceptAvatar(a.id).then(() => toast(`${a.name} is ready`), fail) }),
      button("secondary", "Draw again", { icon: REDO, compact: true, title: "Cut them out of your photos again", onClick: () => drawAgain(a) }),
      button("quiet", "Someone else", { compact: true, title: "Drop this one and pick someone else in your photos", onClick: async () => {
        try { await api.deleteAvatar(a.id); } catch (e) { return fail(e); }
        const sheet = openSheet("photos");
        if (!form.people && form.photos.length) findPeople(sheet.render);
      } }),
    ];
  } else if (failed) {
    meta = stop ? (job?.finished ? `You stopped the drawing · ${clock(job.finished)}` : "You stopped the drawing") : friendlyError(a.error || job || "", { kind: "avatar" }).reason;
    side = pill(stop ? "cancelled" : "error");
    acts = [canDraw(a) && button("secondary", stop ? "Draw again" : "Try again", { icon: REDO, compact: true, onClick: () => drawAgain(a) }),
      button("danger", "Remove", { compact: true, title: `Remove ${a.name}: nothing was drawn`, onClick: () => api.deleteAvatar(a.id).catch(fail) })];
  } else {
    const lock = state.features?.face_lock === false ? null : a.has_embedding ? "face lock" : h("span", { class: "av-nolock", title: ffInstalled()
      ? "No clear face found in the pictures: likeness can't be measured or locked." : "Install FaceFusion (Models) to lock the face and measure the likeness." }, "no face lock");
    meta = [usage(a), lock && " · ", lock];
    acts = [button("secondary", "New image", { icon: "image", compact: true, onClick: () => useAvatarInImage(a.id) }),
      button("secondary", "New video", { icon: "video", compact: true, onClick: () => useAvatarInVideo(a.id) })];
    side = moreMenu(() => [
      { label: "Rename", run: () => rename(name, a) },
      a.source !== "photos" && a.description && { label: "Edit description…", run: () => editDescription(a) },
      canDraw(a) && { label: "Draw pictures again", run: () => drawAgain(a) },
    ], { compact: true, label: `More for ${a.name}`, remove: { label: `Delete ${a.name}…`, run: () => api.deleteAvatar(a.id).catch(fail),
      confirm: { title: `Delete ${a.name}?`, text: "Their pictures go with them. Images and videos you made with them stay.", ok: "Delete" } } });
  }
  const el = h("article", { class: `av-card${draft ? " draft" : ""}`, "data-id": a.id }, refs(a, job),
    h("div", { class: "av-body" },
      h("div", { class: "av-head" }, h("div", { class: "av-id" }, name, h("p", { class: "av-meta" }, meta)), side),
      note && h("p", { class: "av-note" }, note),
      busy && h("div", { class: "bar", role: "progressbar", "aria-label": `Drawing ${a.name}`, "aria-valuenow": Math.round((job?.progress || 0) * 100) },
        h("i", { style: `width:${pct(job?.progress || 0)}` })),
      acts.filter(Boolean).length > 0 && h("div", { class: "av-acts" }, acts)));
  if (ready) contextMenu(el, side);
  return el;
}

// No avatars yet: what one is, and the two ways in (each opens the sheet on its tab). The faces are the app's own
// fictional samples, faded: what you get, not real people.
const DESCRIBE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M5 12h14M5 17h9"/></svg>';
const CAMERA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>';
function empty() {
  const tile = (ic, title, text, cta, tab) => h("button", { type: "button", class: "av-choice", onclick: () => openSheet(tab) },
    h("span", { class: "av-choice-ic", html: ic }), h("b", {}, title), h("span", {}, text), h("span", { class: "av-choice-cta" }, cta));
  const ff = ffInstalled();
  const el = emptyState({ pictures: ["face-1.jpg", "face-2.jpg", "face-3.jpg"].map((f) => `assets/samples/${f}`),
    title: "Make your first avatar",
    text: "Draw a person once — a portrait, a side view and a full body — then pick them in Image or Video and they keep the same face.",
    actions: [tile(DESCRIBE, "Describe a person", "Age, face, hair, eyes, marks. Best for fictional characters.", h("span", {}, "Describe… ", h("kbd", {}, "⌘N")), "describe"),
      state.features?.avatar_photos !== false && tile(CAMERA, "From photos", "1–4 photos of someone who agreed to it; you pick the person.", "Choose photos…", "photos")],
    foot: ["Takes about 2 minutes on this Mac · Face lock needs FaceFusion ", ff ? "(installed)" : h("a", { href: "#models" }, "(install it in Models)")] });
  el.classList.add("av-empty");
  return el;
}

export function avatarsView() {
  const cards = h("div", { class: "cards avatars" });
  const add = button("primary", "New avatar", { icon: "plus", onClick: () => openSheet() });
  const render = () => {
    // a redraw (rename saved, Keep, Draw again…) keeps the keyboard on the same card: same button, else its ⋯ / first button
    const f = document.activeElement, card = cards.contains(f) && f.closest(".av-card");
    const was = card && [card.dataset.id, f.getAttribute("aria-label") || f.textContent];
    add.style.display = state.avatars.length ? "" : "none"; // the empty state offers the two ways in itself
    cards.classList.toggle("cards", state.avatars.length > 0);
    cards.replaceChildren(...(state.avatars.length ? state.avatars.map(avatarCard) : [empty()]));
    const now = was && cards.querySelector(`.av-card[data-id="${was[0]}"]`);
    if (was) (now ? [...now.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || b.textContent) === was[1]) || now.querySelector(".bt-icon, button") : add)?.focus();
  };
  // job progress redraws the cards only while one is being drawn, and never under your typing
  const off = subscribe((w) => {
    if (w === "avatars" || (w === "jobs" && state.avatars.some((a) => a.state === "creating") && !cards.contains(document.activeElement))) render();
  });
  render();
  const root = h("div", { class: "page" },
    h("div", { class: "page-head" }, h("div", {}, h("h1", {}, "Avatars"),
      h("p", { class: "sub", style: "margin:6px 0 0" }, "A person you make once and put in any image or video: the same face every time.")),
      add),
    cards);
  // ⌘N: New avatar (Describe), on this screen only
  const keys = (e) => { if (e.key === "n" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !document.querySelector("dialog[open]")) { e.preventDefault(); openSheet("describe"); } };
  document.addEventListener("keydown", keys);
  root.open = (tab) => openSheet(tab);
  openHere = root;
  if (pending) { const tab = pending; pending = null; queueMicrotask(() => root.isConnected && openSheet(tab)); }
  root.cleanup = () => { off(); document.removeEventListener("keydown", keys); document.querySelector("dialog.av-sheet")?.remove(); };
  return root;
}
