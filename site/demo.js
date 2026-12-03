// Atelier homepage behaviour: the live app demo, the before/after slider, card glow, scroll reveals, copy buttons.
// Timings in the demo come from real runs on an M5 Ultra (image 40 steps ≈ 34 s, face swap ≈ 20 s), shown as a time-lapse.

const $ = (id) => document.getElementById(id);
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- live demo ---------------------------------------------------------------------------------------
const PROMPT = "Cinematic photo of an old luthier's workshop at golden hour, violins hanging on the wall, dust in warm window light, a hand-painted wooden sign reading \"ATELIER\", 35mm film";
const SCENES = ["image", "swap", "monitor"];
let run = 0; // bumps on every scene switch; a scene stops as soon as its token is stale
let current = "image";
let visible = true;

function mini(gpu, vram, ram) {
  $("m-gpu").style.width = gpu + "%"; $("t-gpu").textContent = gpu + "%";
  $("m-vram").style.width = (vram / 240) * 100 + "%"; $("t-vram").textContent = vram + "G";
  $("m-ram").style.width = (ram / 256) * 100 + "%"; $("t-ram").textContent = ram + "G";
}

function show(scene) {
  current = scene;
  document.querySelectorAll(".scene").forEach((s) => { s.hidden = s.dataset.scene !== scene; s.classList.remove("live"); });
  document.querySelectorAll(".side .item").forEach((i) => i.classList.toggle("on", i.dataset.scene === scene));
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.go === scene));
}

async function sceneImage(token) {
  const typed = $("typed"), result = $("result"), noise = document.querySelector(".noise"), prog = $("progress");
  typed.textContent = ""; result.style.opacity = 0; result.style.filter = ""; result.style.transform = ""; noise.style.opacity = 0;
  prog.classList.remove("on"); mini(2, 3, 41);
  for (const ch of PROMPT) { if (token !== run) return; typed.textContent += ch; await sleep(14); }
  await sleep(350);
  $("go-image").classList.add("press"); await sleep(140); $("go-image").classList.remove("press");
  prog.classList.add("on"); $("stage").textContent = "Loading model"; $("clock").textContent = ""; $("bar").style.width = "0%";
  for (let v = 3; v <= 46; v += 4) { if (token !== run) return; mini(35, Math.min(v, 46), 41 + v); await sleep(45); }
  result.style.opacity = 1; noise.style.opacity = .55;
  for (let step = 1; step <= 40; step++) {
    if (token !== run) return;
    const f = step / 40;
    $("stage").textContent = `Image 1/1 · step ${step}/40`;
    $("clock").textContent = `${Math.round(step * 0.85)} s`;
    $("bar").style.width = f * 100 + "%";
    result.style.filter = `blur(${26 * (1 - f) ** 1.6}px) saturate(${0.4 + 0.6 * f}) brightness(${0.7 + 0.3 * f})`;
    result.style.transform = `scale(${1.08 - 0.08 * f})`;
    noise.style.opacity = 0.55 * (1 - f);
    mini(95 + (step % 4), 46, 87);
    await sleep(110);
  }
  prog.classList.remove("on"); mini(4, 46, 87);
  const strip = $("strip"), thumb = document.createElement("img");
  thumb.src = "assets/workshop.jpg"; thumb.alt = ""; thumb.className = "new";
  strip.prepend(thumb); if (strip.children.length > 5) strip.lastElementChild.remove();
  await sleep(2600);
  thumb.classList.remove("new");
}

async function sceneSwap(token) {
  const src = $("drop-src"), tgt = $("drop-tgt"), over = $("swap-result"), scan = $("scan"), prog = $("swap-progress");
  src.classList.remove("in"); tgt.classList.remove("in"); over.classList.remove("show"); prog.classList.remove("on"); scan.style.opacity = 0;
  mini(3, 46, 87);
  await sleep(500); if (token !== run) return; src.classList.add("in");
  await sleep(700); if (token !== run) return; tgt.classList.add("in");
  await sleep(700);
  $("go-swap").classList.add("press"); await sleep(140); $("go-swap").classList.remove("press");
  prog.classList.add("on"); scan.style.opacity = 1;
  for (let p = 0; p <= 100; p += 2) {
    if (token !== run) return;
    $("swap-bar").style.width = p + "%"; $("swap-clock").textContent = `${Math.round(p * 0.2)} s`;
    $("swap-stage").textContent = p < 30 ? "Finding faces" : p < 80 ? "Swapping faces" : "Enhancing detail";
    scan.style.left = p + "%"; mini(60 + (p % 7) * 4, 49, 89);
    await sleep(55);
  }
  scan.style.opacity = 0; over.classList.add("show"); prog.classList.remove("on"); mini(3, 46, 87);
  await sleep(3400);
}

async function sceneMonitor(token) {
  const scene = document.querySelector('.scene[data-scene="monitor"]');
  const set = (id, frac, label) => { $(id).style.strokeDashoffset = 314 * (1 - frac); $("gv" + id.slice(1)).textContent = label; };
  ["g-gpu", "g-mem", "g-ram"].forEach((id) => set(id, 0, "0"));
  scene.classList.remove("live");
  await sleep(250); if (token !== run) return;
  scene.classList.add("live");
  set("g-gpu", .97, "97%"); set("g-mem", 46 / 240, "46 GB"); set("g-ram", 121 / 256, "121 GB");
  mini(97, 46, 121);
  await sleep(4200);
}

const PLAY = { image: sceneImage, swap: sceneSwap, monitor: sceneMonitor };

async function loop(start) {
  const token = ++run;
  let i = SCENES.indexOf(start);
  while (token === run) {
    if (!visible) { await sleep(300); continue; }
    show(SCENES[i]);
    await PLAY[SCENES[i]](token);
    i = (i + 1) % SCENES.length;
  }
}

function staticDemo() { // reduced motion: finished states, tabs switch between them
  $("typed").textContent = PROMPT; $("result").style.cssText = "opacity:1;filter:none;transform:none";
  $("drop-src").classList.add("in"); $("drop-tgt").classList.add("in"); $("swap-result").classList.add("show");
  document.querySelector('.scene[data-scene="monitor"]').classList.add("live");
  [["g-gpu", .97, "97%"], ["g-mem", 46 / 240, "46 GB"], ["g-ram", 121 / 256, "121 GB"]].forEach(([id, f, l]) => {
    $(id).style.strokeDashoffset = 314 * (1 - f); $("gv" + id.slice(1)).textContent = l; });
  mini(4, 46, 87); show("image");
}

document.querySelectorAll(".tabs button").forEach((b) =>
  b.addEventListener("click", () => (reduced ? show(b.dataset.go) : loop(b.dataset.go))));
new IntersectionObserver(([e]) => (visible = e.isIntersecting)).observe($("demo"));
reduced ? staticDemo() : loop("image");

// ---- before / after slider ---------------------------------------------------------------------------
const compare = $("compare");
function setSplit(pct) {
  pct = Math.max(0, Math.min(100, pct));
  $("before").style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
  $("handle").style.left = pct + "%";
  compare.setAttribute("aria-valuenow", Math.round(pct));
}
const fromEvent = (e) => { const r = compare.getBoundingClientRect(); setSplit(((e.clientX - r.left) / r.width) * 100); };
compare.addEventListener("pointerdown", (e) => { compare.setPointerCapture(e.pointerId); fromEvent(e); });
compare.addEventListener("pointermove", (e) => (e.buttons || e.pointerType === "mouse") && fromEvent(e));
compare.addEventListener("keydown", (e) => {
  const now = Number(compare.getAttribute("aria-valuenow"));
  if (e.key === "ArrowLeft") setSplit(now - 5);
  if (e.key === "ArrowRight") setSplit(now + 5);
});

// ---- card glow follows the pointer ---------------------------------------------------------------------
document.querySelectorAll(".card").forEach((card) => card.addEventListener("pointermove", (e) => {
  const r = card.getBoundingClientRect();
  card.style.setProperty("--x", e.clientX - r.left + "px");
  card.style.setProperty("--y", e.clientY - r.top + "px");
}));

// ---- scroll reveal -------------------------------------------------------------------------------------
const io = new IntersectionObserver((entries) => entries.forEach((e) => {
  if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
}), { threshold: 0.12 });
document.querySelectorAll(".reveal").forEach((el, i) => { el.style.transitionDelay = `${(i % 4) * 70}ms`; io.observe(el); });

// ---- copy buttons --------------------------------------------------------------------------------------
document.querySelectorAll(".copy").forEach((btn) => btn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(btn.previousElementSibling.textContent);
    btn.textContent = "Copied";
  } catch { btn.textContent = "Select and copy"; }
  setTimeout(() => (btn.textContent = "Copy"), 1600);
}));
