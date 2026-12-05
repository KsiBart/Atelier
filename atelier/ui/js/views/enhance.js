// The prompt helper on Image and Video (board "Proposed v2 · Prompt helper", backend prompt_helper.py): a quiet Enhance
// button on the Prompt label row (⌘E), shown only while Settings › Prompt helper is on, and one compare card over the
// canvas: yours, unchanged, beside the helper's version with the words it added underlined. Only "Use enhanced" (⌘↩)
// writes into the prompt box, with Undo; Keep mine (Esc) and every failure leave the box as it was.
//
//   enhancer(kind, {get, set, model, hidden}) -> {button, card, refresh, cleanup}
//     get() the prompt in the box; set(text) puts text in the box (and focuses it); model() the model id the prompt is
//     for; hidden() true where enhancing makes no sense (an edit instruction). button goes on the label row, card into
//     studio's `overlay`; call refresh() after each rebuild and cleanup() when the screen closes.

import { brandName, setting, subscribe } from "../store.js";
import { button, icon, modelName, pill } from "../kit.js";
import { h, toast } from "../ui.js";
import { openSettings } from "./settings.js";

// The helper's words as runs [{text, added}]: added = not part of the longest common word sequence with yours
// (case and punctuation ignored), so the underline shows exactly what the helper put in.
export function diffWords(mine, theirs) {
  const key = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const a = mine.split(/\s+/).filter(Boolean).map(key), b = theirs.split(/\s+/).filter(Boolean), bk = b.map(key);
  const L = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] && a[i] === bk[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const runs = [];
  const push = (text, added) => { const last = runs.at(-1); if (last && last.added === added) last.text += ` ${text}`; else runs.push({ text, added }); };
  for (let i = 0, j = 0; j < b.length;) {
    if (i < a.length && a[i] && a[i] === bk[j]) { push(b[j], false); i++; j++; }
    else if (i < a.length && L[i + 1][j] >= L[i][j + 1]) i++;
    else { push(b[j], !!bk[j]); j++; } // a lone dash or quote is not "added"
  }
  return runs;
}
console.assert(JSON.stringify(diffWords("a cat, sleeping", "A ginger cat sleeping soundly.")) ===
  '[{"text":"A","added":false},{"text":"ginger","added":true},{"text":"cat sleeping","added":false},{"text":"soundly.","added":true}]', "diffWords");

const MAX_PROMPT = 4000; // prompt_helper.MAX_PROMPT
const hostOf = (url) => { try { return new URL(url).hostname; } catch { return url || ""; } };
const wait = (s) => (s >= 120 && s % 60 === 0 ? `${s / 60} min` : `${s} s`);
// what each answer looks like: title, pill [word, tone], the buttons' order (the first one is the primary)
const STATES = {
  no_model: { title: "No model loaded", pill: ["No model", "warn"], acts: ["again", "settings"] },
  unreachable: { title: "Can't reach the helper", pill: ["Unreachable", "err"], acts: ["again", "settings"] },
  // timeout: the wait the server used, sent with its answer (this page's copy of the setting can be stale)
  timeout: { title: (s) => `No answer in ${wait(s.wait ?? setting("prompt_helper_timeout"))}`, pill: ["Timed out", "err"], acts: ["again", "keep"] },
  blocked: { title: "Not used", pill: ["Blocked", "err"], acts: ["keep", "again"] },
  off: { title: "The prompt helper is off", pill: ["Off", "neutral"], acts: ["settings", "keep"] },
  error: { title: "The helper's answer can't be used", pill: ["Error", "err"], acts: ["again", "settings"] },
};

export function enhancer(kind, { get, set, model, hidden = () => false }) {
  const btn = button("quiet", "Enhance", { icon: "sparkle", compact: true, cls: "bt-enhance", title: "Rewrite the prompt with the prompt helper (⌘E)",
    attrs: { "aria-keyshortcuts": "Meta+E" }, onClick: () => run() });
  const card = h("section", { class: "enh-card", hidden: true, "aria-label": "Prompt helper" });
  const said = h("span", { class: "sr-only", role: "status" }); // announces each new state once
  let ctrl = null, now = null, sent = "", tick = null; // the request in flight, what the card shows, the prompt sent

  const refresh = () => {
    btn.hidden = !setting("prompt_helper") || hidden();
    if (btn.hidden && !card.hidden) close(false);
  };
  const close = (refocus = true) => {
    ctrl?.abort();
    ctrl = null; now = null;
    clearInterval(tick);
    const inside = card.contains(document.activeElement);
    card.hidden = true;
    card.replaceChildren();
    if (refocus && inside) set(get()); // focus back in the prompt box, its text as it is
  };
  const use = () => {
    const before = get(), text = now.enhanced;
    close(false);
    set(text);
    toast("Enhanced prompt in the box", false, { label: "Undo", run: () => {
      if (get() === text) set(before);
      else toast("You edited the prompt since, so Undo left it as it is", true); // never throw away what was typed after Use
    } });
  };

  async function run() {
    if (btn.hidden) return;
    const text = get().trim();
    if (!text) return toast("Write a prompt first", true);
    if (text.length > MAX_PROMPT) return toast(`The prompt is over ${MAX_PROMPT} characters: shorten it to enhance it`, true); // the helper is never asked
    const focusIn = card.contains(document.activeElement) || document.activeElement === btn;
    ctrl?.abort();
    const me = (ctrl = new AbortController());
    sent = text;
    const t0 = Date.now();
    draw({ state: "loading" }, focusIn);
    clearInterval(tick);
    tick = setInterval(() => { const s = card.querySelector(".enh-secs"); if (s) s.textContent = `${Math.round((Date.now() - t0) / 1000)} s`; }, 1000);
    let body;
    try {
      const res = await fetch("/api/prompts/enhance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, prompt: text }), signal: me.signal });
      body = await res.json().catch(() => ({ detail: res.statusText }));
    } catch (e) {
      if (me.signal.aborted) return; // Stop, Keep mine or a new try
      body = { state: "error", detail: `The app's server did not answer (${e.message}). Your prompt is unchanged.` };
    }
    if (ctrl !== me) return;
    ctrl = null;
    clearInterval(tick);
    const again = card.contains(document.activeElement) || document.activeElement === btn || document.activeElement === document.body;
    // the card comes from `state`, never the status code; no state and no text (a bad request) is an error
    draw(body.state || typeof body.enhanced !== "string" ? { state: STATES[body.state] ? body.state : "error", detail: body.detail || "No answer.", wait: body.wait } : { state: "done", ...body }, again);
  }

  function draw(s, focusIn) {
    now = s;
    const address = setting("prompt_helper_url");
    const st = STATES[s.state];
    const act = {
      again: (primary) => button(primary ? "primary" : "quiet", "Try again", { icon: "reuse", onClick: () => run(), attrs: { "data-act": "again" } }),
      settings: (primary) => button(primary ? "primary" : "quiet", "Open Settings", { onClick: () => { close(false); openSettings("helper"); } }),
      keep: (primary) => button(primary ? "secondary" : "quiet", "Keep mine", { onClick: () => close() }),
    };
    let head, body, foot;
    if (s.state === "loading") {
      head = ["Enhancing…", null, [setting("prompt_helper_model"), h("span", { class: "enh-secs" }, "0 s")]];
      body = h("div", { class: "enh-body" }, h("p", { class: "enh-yours" }, `Yours: ${sent}`),
        h("div", { class: "enh-skel", "aria-hidden": "true" }, h("i"), h("i"), h("i"), h("i")));
      foot = [button("secondary", "Stop", { icon: "stop", title: "Stop asking the helper", onClick: () => close() }), h("span", { class: "enh-note" }, "Your text stays in the box while it works")];
    } else if (s.state === "done") {
      const words = s.enhanced.split(/\s+/).filter(Boolean).length;
      head = ["Enhanced prompt", !s.local && ["Remote", "warn"], [s.local && s.model, s.local ? "on this Mac" : hostOf(s.address), `${(s.ms / 1000).toFixed(1)} s`]];
      body = h("div", { class: "enh-body" },
        (s.warnings || []).map((w) => h("p", { class: "enh-warn" }, icon("alert"), h("span", {}, w))),
        h("div", { class: "enh-cols" },
          h("div", { class: "enh-col" }, h("div", { class: "enh-label" }, "Yours · unchanged"), h("p", {}, sent)),
          h("div", { class: "enh-col" }, h("div", { class: "enh-label" }, h("span", {}, `Enhanced for ${modelName(model()) || (kind === "video" ? "video" : "images")}`), h("span", {}, `${words} words`)),
            h("p", { class: "enh-text" }, diffWords(sent, s.enhanced).flatMap((r, i) => [i ? " " : "", r.added ? h("u", {}, r.text) : r.text])))));
      foot = [button("primary", "Use enhanced", { kbd: "⌘↩", onClick: use, attrs: { "data-act": "use" } }), act.keep(true), act.again(false),
        h("span", { class: "enh-note" }, "⌘↩ use · Esc keep mine")];
    } else {
      head = [typeof st.title === "function" ? st.title(s) : st.title, st.pill, [hostOf(address)]];
      body = h("div", { class: "enh-body" }, h("p", {}, s.detail),
        s.state === "no_model" && h("p", { class: "enh-note" }, `${brandName()} never loads or unloads models in the helper.`));
      foot = st.acts.map((a, i) => act[a](i === 0));
    }
    const [title, p, meta] = head;
    card.replaceChildren(
      h("header", { class: "enh-head" }, icon("sparkle"), h("h3", {}, title), p && pill(null, { label: p[0], tone: p[1] }),
        h("span", { class: "enh-meta", title: s.model ? `Model: ${s.model}` : null }, meta.filter(Boolean).flatMap((m, i) => [i ? " · " : "", m])),
        button("quiet", "", { icon: "close", compact: true, title: s.state === "loading" ? "Stop (esc)" : "Keep mine (esc)", onClick: () => close() })),
      body, h("footer", { class: "enh-foot" }, foot), said);
    card.dataset.state = s.state;
    card.hidden = false;
    said.textContent = s.state === "loading" ? "" : title;
    if (focusIn) card.querySelector(".enh-foot .bt")?.focus();
  }

  // ⌘E asks (also from the prompt box); with the card open Esc keeps yours and ⌘↩ uses the helper's (before Generate's ⌘↩)
  const keys = (e) => {
    if (!btn.isConnected || document.querySelector(".lightbox, .menu, dialog[open], .extend-pop") || e.target.closest?.(".preset-menu")) return;
    if (e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === "e") {
      if (btn.hidden) return;
      e.preventDefault(); e.stopPropagation(); run();
    } else if (!card.hidden && e.key === "Escape") {
      e.preventDefault(); e.stopPropagation(); close();
    } else if (!card.hidden && now?.state === "done" && e.key === "Enter" && e.metaKey) {
      e.preventDefault(); e.stopPropagation(); use();
    }
  };
  document.addEventListener("keydown", keys, true);
  const off = subscribe((w) => w === "settings" && refresh());
  refresh();
  return { button: btn, card, refresh, cleanup: () => { close(false); off(); document.removeEventListener("keydown", keys, true); } };
}
