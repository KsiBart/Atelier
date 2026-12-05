// Compare (i4): a run's images side by side. Heart the keepers; "Delete the other n" moves the rest to the Trash
// (undo in the toast, Put Back in Finder). 1–9 toggle a heart, ← → go to the next run of several, Esc closes.

import { api, jobsOf, screenOf, state, subscribe } from "../store.js";
import { h, lightbox, media, toast } from "../ui.js";

const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>';
const TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
// output n of a run is saved as <job id>-n.png (engines.output_path), so its seed stays right after others are deleted
const nth = (path) => Number(/-(\d+)\.\w+$/.exec(path)?.[1] || 0);

export function openCompare(job) {
  document.querySelector(".compare")?.close();
  const back = document.activeElement;
  let id = job.id, keep = new Set();
  const stacks = () => jobsOf(screenOf(job.kind)).filter((j) => j.outputs.length > 1 && j.state !== "running" && j.state !== "queued");
  const box = h("div", { class: "compare", role: "dialog", "aria-modal": "true", "aria-labelledby": "compare-title", tabindex: -1 });
  const close = () => { off(); document.removeEventListener("keydown", keys, true); box.remove(); back?.focus?.(); };
  box.close = close;
  const toggle = (i) => { keep.has(i) ? keep.delete(i) : keep.add(i); render(); };
  const page = (d) => {
    const list = stacks(), at = list.findIndex((j) => j.id === id);
    if (list.length < 2) return;
    id = list[(at + d + list.length) % list.length].id;
    keep = new Set();
    render();
  };
  const remove = async () => {
    const j = state.jobs.get(id), drop = j.outputs.map((_, i) => i).filter((i) => !keep.has(i));
    try {
      const undo = await api.trash(id, drop);
      // the keepers' run becomes a favourite (Gallery's heart, params.favourite); a build without that route skips it
      fetch(`/api/jobs/${id}/favourite`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on: true }) }).catch(() => {});
      close();
      toast(`Moved ${drop.length} to the Trash`, false, { label: "Undo", run: () => api.untrash(id, undo).catch((e) => toast(e.message, true)) });
    } catch (e) { toast(e.message, true); }
  };
  const keys = (e) => {
    if (e.target.closest?.("input, textarea, select") || document.querySelector(".lightbox")) return;
    const n = state.jobs.get(id)?.outputs.length || 0;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft") page(-1);
    else if (e.key === "ArrowRight") page(1);
    else if (/^[1-9]$/.test(e.key) && Number(e.key) <= n) toggle(Number(e.key) - 1);
    else if (e.key === "Tab") { // keep focus inside the dialog
      const f = [...box.querySelectorAll("button:not(:disabled)")];
      if (e.shiftKey ? document.activeElement === f[0] : document.activeElement === f.at(-1)) { e.preventDefault(); (e.shiftKey ? f.at(-1) : f[0]).focus(); }
      return;
    } else return;
    e.preventDefault();
    e.stopPropagation(); // the studio's own ← → must not flip the canvas underneath
  };
  const render = () => {
    const j = state.jobs.get(id);
    if (!j || j.outputs.length < 2) return close();
    const p = j.params, n = j.outputs.length, model = state.models.find((m) => m.id === j.model)?.name || j.model;
    const seed = (path) => typeof p.seed === "number" && !p.extend ? p.seed + nth(path) : null;
    const seeds = j.outputs.map(seed).filter((s) => s != null);
    const others = n - keep.size;
    box.replaceChildren(
      h("header", {},
        h("div", {}, h("h2", { id: "compare-title" }, `Compare · ${n} images`),
          h("p", {}, [p.prompt, model, seeds.length && `seed${seeds.length > 1 ? `s ${Math.min(...seeds)}…${Math.max(...seeds)}` : ` ${seeds[0]}`}`].filter(Boolean).join(" · "))),
        h("button", { class: "btn", onclick: close }, "✕  Close")),
      h("div", { class: `compare-grid${n > 4 ? " wide" : ""}` }, j.outputs.map((path, i) => {
        const on = keep.has(i), s = seed(path);
        return h("figure", { class: on ? "on" : "", onclick: () => toggle(i), ondblclick: () => lightbox(j, { index: i }) },
          media(path),
          h("button", { class: "heart", "aria-pressed": String(on), "aria-label": `Keep image ${i + 1}`, title: `Keep (${i + 1})`, html: HEART, onclick: (e) => { e.stopPropagation(); toggle(i); } }),
          h("figcaption", { class: "badge" }, `${i + 1}${s != null ? ` · seed ${s}` : ""}`));
      })),
      h("footer", { class: "card" },
        h("span", {}, h("b", {}, `${keep.size} favourite${keep.size === 1 ? "" : "s"}`), h("span", { class: "hint" }, ` · press 1–${Math.min(n, 9)} to toggle${stacks().length > 1 ? ", ← → to page through stacks" : ""}`)),
        h("span", { class: "acts" },
          h("button", { class: "btn", onclick: close }, "Keep all"),
          h("button", { class: "btn danger-fill", disabled: !keep.size || !others, title: keep.size ? "" : "Heart the images to keep first", html: `${TRASH}<span>Delete the other ${others}</span>`, onclick: remove }))));
  };
  const off = subscribe((w) => w === "jobs" && box.isConnected && render());
  document.addEventListener("keydown", keys, true);
  render();
  document.body.append(box);
  box.focus();
}
