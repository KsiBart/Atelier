// "Extend…" on an image result (board 1-extend-popover): an anchored popover. Pick a frame (drawn, so you see where the
// new pixels go) and it previews as a dashed area on the picture; say what the new area shows (optional); Extend or ↩
// starts the job, Cancel or Esc closes. The original stays in the middle with its own pixels; Qwen-Image paints the rest
// (engines/outpaint.py). The result joins the Image strip, marked Extended.

import { api, state } from "../store.js";
import { button, modelName, rovingFocus } from "../kit.js";
import { h, mediaUrl, toast } from "../ui.js";

const FRAMES = [["21:9", 21 / 9], ["16:9", 16 / 9], ["4:3", 4 / 3], ["1:1", 1], ["3:4", 3 / 4], ["9:16", 9 / 16], ["margin", null]];
const MARGIN = 0.125; // outpaint.MARGIN: each side grows by an eighth
const MODELS = ["qwen-image-2.1", "qwen-image-2.1-turbo"]; // the full model first: better borders

// outpaint.canvas: (canvas width, height, x, y of the original), or null when the picture already has that shape
export function frameOf(w, h, shape) {
  if (shape === "margin") { const dx = Math.round(w * MARGIN), dy = Math.round(h * MARGIN); return [w + 2 * dx, h + 2 * dy, dx, dy]; }
  const a = FRAMES.find(([s]) => s === shape)[1];
  const [cw, ch] = w / h < a ? [Math.round(h * a), h] : [w, Math.round(w / a)];
  return Math.max(cw / w, ch / h) < 1.02 ? null : [cw, ch, (cw - w) >> 1, (ch - h) >> 1];
}

// A frame drawn: the new shape dashed, the picture filled inside it
function drawing(shape, w, h, on) {
  const W = 56, H = 40, f = frameOf(w, h, shape) || [w, h, 0, 0];
  const s = Math.min(W / f[0], H / f[1]), fw = f[0] * s, fh = f[1] * s, iw = w * s, ih = h * s;
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true"><rect x="${(W - fw) / 2}" y="${(H - fh) / 2}" width="${fw}" height="${fh}" rx="3" class="fr${on ? " on" : ""}"/>`
    + `<rect x="${(W - iw) / 2}" y="${(H - ih) / 2}" width="${iw}" height="${ih}" rx="2" class="pic${on ? " on" : ""}"/></svg>`;
}

let current = null; // the open popover, one at a time: {pop, close}

// [Extend… button, popover] for output `index` of a finished run. The popover is fixed over the page, so it can sit
// in a toolbar or the lightbox; its preview covers the picture it belongs to (the canvas stage or the lightbox media).
export function extendButton(job, index = 0) {
  const btn = button("secondary", "Extend…", { icon: "extend", title: "Make the picture wider or taller: the scene continues into the new area, the original stays as it is",
    attrs: { "aria-haspopup": "dialog", "aria-expanded": "false" } });
  const pop = h("div", { class: "extend-pop", role: "dialog", "aria-label": "Extend picture", hidden: true });
  let size = null, shape = null, overlay = null, anchor = btn;
  const model = () => MODELS.find((id) => state.models.find((m) => m.id === id)?.status.state === "installed");
  const target = () => anchor.closest(".lightbox")?.querySelector(".media") || anchor.closest(".canvas")?.querySelector(".stage");

  const place = () => {
    const b = anchor.getBoundingClientRect(), bar = (anchor.closest(".result-bar, aside") || anchor).getBoundingClientRect(), p = pop.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(bar.right - p.width, innerWidth - p.width - 8))}px`;
    const above = b.top - 12 - p.height; // above the button, else under it
    pop.style.top = `${above >= 8 ? above : Math.max(8, Math.min(b.bottom + 8, innerHeight - p.height - 8))}px`;
    const t = target()?.getBoundingClientRect();
    if (overlay && t) Object.assign(overlay.style, { left: `${t.left}px`, top: `${t.top}px`, width: `${t.width}px`, height: `${t.height}px` });
  };
  // the dashed preview of the new frame over the picture
  const preview = () => {
    overlay?.remove();
    overlay = null;
    const f = shape && size && frameOf(size[0], size[1], shape);
    if (!f || !target()) return;
    const [cw, ch, x, y] = f;
    overlay = h("div", { class: "extend-preview", "aria-hidden": "true" },
      h("div", { class: "frame", style: `aspect-ratio:${cw}/${ch}; width:min(100cqw, calc(100cqh * ${cw / ch}))` },
        h("img", { src: mediaUrl(job.outputs[index]), alt: "", style: `left:${(x / cw) * 100}%; top:${(y / ch) * 100}%; width:${(size[0] / cw) * 100}%` }),
        h("span", { class: "badge" }, shape === "margin" ? "Margin preview" : `${shape} preview`)));
    document.body.append(overlay);
    place();
  };
  const render = () => {
    const m = model(), f = shape && size && frameOf(size[0], size[1], shape);
    const frames = h("div", { class: "frames", role: "radiogroup", "aria-label": "New frame" }, FRAMES.map(([s]) => {
      const ok = !size || frameOf(size[0], size[1], s);
      return h("button", { type: "button", role: "radio", class: "frame-opt", "aria-checked": String(s === shape), disabled: !ok,
        title: ok ? (s === "margin" ? "The same shape, an eighth larger on every side" : `Extend to ${s}`) : `The picture is already ${s}`,
        onclick: () => { shape = s; render(); preview(); pop.querySelector(`[aria-checked="true"]`)?.focus(); } },
        h("span", { html: size ? drawing(s, size[0], size[1], s === shape) : "" }), s === "margin" ? "Margin" : s);
    }));
    go.disabled = !m || !f;
    note.textContent = !m ? "Install Qwen-Image 2.1 in Models to extend pictures"
      : f ? `${f[0]}×${f[1]} · ${modelName(m)} · joins the strip as “Extended”` : "Pick a frame";
    pop.replaceChildren(
      h("div", { class: "pop-head" }, h("b", {}, "Extend picture"), h("span", {}, "Original stays untouched")),
      h("p", { class: "pop-sub" }, "Pick the new frame. The scene continues into the dashed area."),
      frames,
      h("label", { class: "pop-label", for: inputId }, "New area shows ", h("span", {}, "(optional)")),
      prompt,
      h("div", { class: "pop-foot" }, note, h("span", { class: "pop-acts" }, cancel, go)));
    rovingFocus(frames, ".frame-opt:not(:disabled)");
    // a radio group: Tab lands on the picked frame, and the arrows pick as they move
    const on = frames.querySelector('[aria-checked="true"]:not(:disabled)');
    if (on) frames.querySelectorAll(".frame-opt").forEach((b) => (b.tabIndex = b === on ? 0 : -1));
    frames.addEventListener("keydown", (e) => { const t = document.activeElement; if (/^(Arrow|Home$|End$)/.test(e.key) && frames.contains(t) && t !== on) t.click(); });
  };
  const inputId = `ext-${Math.random().toString(36).slice(2, 8)}`;
  const prompt = h("input", { type: "text", id: inputId, placeholder: "more of the table, a folded newspaper…", autocomplete: "off" });
  const note = h("span", { class: "pop-note" });
  const cancel = button("secondary", "Cancel", { compact: true, onClick: () => close(true) });
  const go = button("primary", "Extend", { compact: true, kbd: "↩", onClick: () => start() });

  const keys = (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === "Enter" && !e.target.closest("button")) { e.preventDefault(); start(); }
    else if (e.key === "Tab") { // focus stays in the popover until it closes
      const f = [...pop.querySelectorAll("button:not(:disabled), input")].filter((x) => x.tabIndex >= 0);
      if (e.shiftKey ? document.activeElement === f[0] : document.activeElement === f.at(-1)) { e.preventDefault(); (e.shiftKey ? f.at(-1) : f[0]).focus(); }
    }
    e.stopPropagation(); // ← → stay in the popover: they must not flip the canvas or the lightbox
  };
  pop.addEventListener("keydown", keys);
  const outside = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(false); };
  // the toolbar is rebuilt when another result shows: the popover goes with it
  const gone = new MutationObserver(() => { if (!anchor.isConnected) close(false); });
  const close = (refocus) => {
    if (pop.hidden) return;
    pop.hidden = true;
    gone.disconnect();
    pop.remove();
    overlay?.remove();
    overlay = null;
    anchor.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
    window.removeEventListener("resize", place);
    if (current?.pop === pop) current = null;
    if (refocus) anchor.focus();
  };
  const open = async (from = btn) => {
    current?.close(false);
    current = { pop, close };
    anchor = from;
    document.body.append(pop); // placed with fixed coordinates
    pop.hidden = false;
    anchor.setAttribute("aria-expanded", "true");
    gone.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", place);
    if (!size) {
      render();
      place();
      size = await new Promise((ok) => { const i = new Image(); i.onload = () => ok([i.naturalWidth, i.naturalHeight]); i.onerror = () => ok(null); i.src = mediaUrl(job.outputs[index]); });
      shape ??= size && FRAMES.map(([s]) => s).find((s) => frameOf(size[0], size[1], s));
    }
    if (pop.hidden) return;
    render();
    place();
    preview();
    prompt.focus();
  };
  const start = async () => {
    const m = model();
    if (go.disabled || !m) return;
    const s = shape, text = prompt.value.trim();
    close(true);
    try {
      const { name } = await api.useResult(job.id, index);
      await api.submit("image", m, { image: name, extend: { shape: s }, prompt: text });
      toast(s === "margin" ? "Extending all round…" : `Extending to ${s}…`);
      prompt.value = "";
    } catch (err) {
      toast(err.message, true);
    }
  };
  btn.addEventListener("click", (e) => { e.stopPropagation(); pop.hidden ? open() : close(true); });
  btn.openFrom = open; // from a ⋯ item: the popover sits by that menu's button
  return [btn, null];
}
