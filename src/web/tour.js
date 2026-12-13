// A guided tour of the page: a spotlight on one control at a time and a card that explains it.
// It opens by itself the first time (until finished or skipped), from the top bar's ? menu,
// with ?tour=1, and per panel from each panel's ? button.
import {t} from "/i18n.js";
import {hideTip} from "/tips.js";

const KEY = "tour.v1";
// panel: which panel's ? button runs the step; open: folds to open so the target shows.
const STEPS = [
  {id: "welcome", panel: "", target: null},
  {id: "model", panel: "", target: "#model-chip"},
  {id: "theme", panel: "", target: "#theme-toggle"},
  {id: "describe", panel: "compose", target: "#form textarea[name=caption]"},
  {id: "duration", panel: "compose", target: "#duration-block"},
  {id: "style", panel: "compose", target: "#style-panel", open: ["#style-panel"]},
  {id: "max", panel: "compose", target: "#max-mode-label", open: ["#style-panel"]},
  {id: "loop", panel: "compose", target: "#seamless-loop-label", open: ["#style-panel"]},
  {id: "expert", panel: "compose", target: ".compose details.advanced", open: []},
  {id: "generate", panel: "compose", target: "#generate"},
  {id: "library", panel: "library", target: ".history"},
  {id: "upload", panel: "library", target: "#upload-song"},
  {id: "sections", panel: "song", target: "#song-wave"},
  {id: "extend", panel: "song", target: "#extend-panel"},
  {id: "section", panel: "song", target: "#section-panel"},
  {id: "lyric", panel: "song", target: "#lyric-panel"},
  {id: "remix", panel: "song", target: "#remix-panel"},
  {id: "daw", panel: "song", target: "#send-daw"},
  {id: "tips", panel: "", target: ".compose details.advanced summary"},
];

let steps = [], index = 0, nodes = null;

function visible(selector) {
  const node = selector && document.querySelector(selector);
  if (!node) return null;
  const box = node.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && !node.closest("[hidden]") ? node : null;
}

function build() {
  const shade = document.createElement("div"), spot = document.createElement("div"), card = document.createElement("div");
  shade.className = "tour-shade";
  spot.className = "tour-spot";
  card.className = "tour-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.innerHTML = '<h3 id="tour-title"></h3><p id="tour-body"></p><div class="tour-foot"><span class="figures" id="tour-count"></span>' +
    '<button type="button" class="quiet" id="tour-skip"></button><button type="button" id="tour-back"></button>' +
    '<button type="button" class="primary" id="tour-next"></button></div>';
  card.setAttribute("aria-labelledby", "tour-title");
  shade.onclick = () => finish(false);
  document.body.append(shade, spot, card);
  card.querySelector("#tour-skip").onclick = () => finish(false);
  card.querySelector("#tour-back").onclick = () => go(index - 1);
  card.querySelector("#tour-next").onclick = () => (index >= steps.length - 1 ? finish(true) : go(index + 1));
  return {shade, spot, card};
}

function position(target) {
  const {spot, card} = nodes;
  const margin = 12;
  if (!target) {
    spot.style.cssText = `left:50%;top:40%;width:0;height:0`;
    card.style.left = `${Math.round((window.innerWidth - card.offsetWidth) / 2)}px`;
    card.style.top = `${Math.round(window.innerHeight * 0.3)}px`;
    return;
  }
  const box = target.getBoundingClientRect(), pad = 6;
  const height = Math.min(box.height, window.innerHeight * 0.6);
  spot.style.cssText = `left:${box.left - pad}px;top:${box.top - pad}px;width:${box.width + 2 * pad}px;height:${height + 2 * pad}px`;
  const width = card.offsetWidth, cardHeight = card.offsetHeight;
  let left = box.right + 16, top = box.top;
  if (left + width > window.innerWidth - margin) left = box.left - width - 16;
  if (left < margin) {
    left = Math.max(margin, Math.min(window.innerWidth - width - margin, box.left));
    top = box.top + height + 16;
    if (top + cardHeight > window.innerHeight - margin) top = box.top - cardHeight - 16;
  }
  top = Math.max(margin, Math.min(window.innerHeight - cardHeight - margin, top));
  card.style.left = `${Math.round(left)}px`;
  card.style.top = `${Math.round(top)}px`;
}

function go(next) {
  index = Math.max(0, Math.min(steps.length - 1, next));
  const step = steps[index];
  (step.open || []).forEach((selector) => { const fold = document.querySelector(selector); if (fold) fold.open = true; });
  const target = visible(step.target);
  target?.scrollIntoView({block: "nearest", behavior: "auto"});
  const {card} = nodes;
  card.querySelector("#tour-title").textContent = t(`tour.${step.id}.title`);
  card.querySelector("#tour-body").textContent = t(`tour.${step.id}.body`);
  card.querySelector("#tour-count").textContent = t("tour.step", {n: index + 1, total: steps.length});
  card.querySelector("#tour-skip").textContent = t("tour.skip");
  card.querySelector("#tour-back").textContent = t("tour.back");
  card.querySelector("#tour-back").hidden = index === 0;
  card.querySelector("#tour-next").textContent = t(index >= steps.length - 1 ? "tour.done" : "tour.next");
  requestAnimationFrame(() => position(target));
  card.querySelector("#tour-next").focus();
}

function onKey(event) {
  if (!nodes) return;
  if (event.key === "Escape") finish(false);
  else if (event.key === "ArrowRight") go(index + 1);
  else if (event.key === "ArrowLeft") go(index - 1);
}
function onResize() { if (nodes) position(visible(steps[index].target)); }

function finish(done) {
  if (!nodes) return;
  Object.values(nodes).forEach((node) => node.remove());
  nodes = null;
  document.removeEventListener("keydown", onKey, true);
  window.removeEventListener("resize", onResize);
  try { localStorage.setItem(KEY, done ? "done" : "skipped"); } catch { /* storage may be unavailable */ }
}

// The whole tour, or one panel's steps; steps whose control is not on screen are left out.
export function startTour(panel = null) {
  if (nodes) finish(false);
  hideTip();
  document.querySelectorAll(".menu[open]").forEach((menu) => { menu.open = false; });
  steps = STEPS.filter((step) => (panel === null || step.panel === panel) &&
    (!step.target || (step.open || []).length || visible(step.target)));
  if (!steps.length) return;
  nodes = build();
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", onResize);
  go(0);
}

export function setupTour() {
  document.getElementById("tour-start").onclick = () => startTour();
  document.getElementById("tour-reset").onclick = () => {
    try { localStorage.removeItem(KEY); } catch { /* storage may be unavailable */ }
    document.getElementById("help-menu").open = false;
    const button = document.getElementById("tour-reset");
    button.textContent = t("tour.reset.done");
    setTimeout(() => { button.textContent = t("tour.reset"); }, 1800);
  };
  document.querySelectorAll("[data-tour-panel]").forEach((button) => {
    button.onclick = () => startTour(button.dataset.tourPanel);
  });
  const asked = new URLSearchParams(location.search).get("tour") === "1";
  let seen = null;
  try { seen = localStorage.getItem(KEY); } catch { /* storage may be unavailable */ }
  if (asked || !seen) setTimeout(() => startTour(), 900);
}
