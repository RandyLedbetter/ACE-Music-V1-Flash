// One floating tooltip for every element with data-tip="key" (or data-tip-text, text that is
// not translated): shown on hover and on keyboard focus (of the element or of the field its
// label holds), hidden on Escape, scroll or leave.
import {t} from "/i18n.js";

const DELAY = 300;
let tip, owner = null, timer = 0, described = null;

// Explanations can be turned off in Settings.
export function tipsEnabled() {
  try { return localStorage.getItem("mb-tips") !== "off"; } catch { return true; }
}
export function setTipsEnabled(on) {
  try { localStorage.setItem("mb-tips", on ? "on" : "off"); } catch { /* storage may be unavailable */ }
  document.documentElement.classList.toggle("tips-off", !on);
  if (!on) hideTip();
}

// The tooltip is a manual popover: in the top layer it shows above an open dialog too.
function element() {
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "mb-tip";
    tip.id = "mb-tip";
    tip.setAttribute("role", "tooltip");
    tip.popover = "manual";
    document.body.append(tip);
  }
  return tip;
}
function raise(node) {
  try {
    // Opening it again puts it above a dialog opened after it.
    if (node.matches(":popover-open")) node.hidePopover();
    node.showPopover();
  } catch { /* without popovers it is an ordinary fixed element */ }
}

// The element whose tip applies to `node`: itself or an ancestor with data-tip, or the tip of
// the label text beside a focused field.
function source(node) {
  if (!(node instanceof Element)) return null;
  const direct = node.closest("[data-tip]");
  if (direct) return direct;
  const label = node.closest("label");
  return label?.querySelector(":scope > [data-tip], :scope > span > [data-tip]") || null;
}

function place(anchor) {
  const box = anchor.getBoundingClientRect(), card = element().getBoundingClientRect();
  const margin = 10, gap = 9;
  let side = "top", top = box.top - card.height - gap;
  if (top < margin) { side = "bottom"; top = box.bottom + gap; }
  const centre = box.left + Math.min(box.width, 180) / 2;
  const left = Math.max(margin, Math.min(window.innerWidth - card.width - margin, centre - card.width / 2));
  tip.dataset.side = side;
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
  tip.style.setProperty("--arrow", `${Math.round(Math.max(14, Math.min(card.width - 14, centre - left)))}px`);
}

function show(anchor, focused) {
  if (!tipsEnabled()) return;
  owner = anchor;
  const node = element();
  node.textContent = anchor.dataset.tipText || t(anchor.dataset.tip);
  delete node.dataset.show;
  node.style.left = "-9999px";
  raise(node);
  requestAnimationFrame(() => {
    if (owner !== anchor) return;
    place(anchor);
    node.dataset.show = "";
  });
  if (focused) {
    described = focused;
    focused.setAttribute("aria-describedby", node.id);
  }
}

export function hideTip() {
  clearTimeout(timer);
  owner = null;
  if (tip) {
    delete tip.dataset.show;
    try { if (tip.matches(":popover-open")) tip.hidePopover(); } catch { /* not a popover */ }
  }
  if (described) { described.removeAttribute("aria-describedby"); described = null; }
}

function later(anchor, focused) {
  clearTimeout(timer);
  if (!anchor) { hideTip(); return; }
  if (anchor === owner) return;
  timer = setTimeout(() => show(anchor, focused), DELAY);
}

export function setupTips() {
  document.documentElement.classList.toggle("tips-off", !tipsEnabled());
  document.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch") return;
    const anchor = event.target instanceof Element ? event.target.closest("[data-tip]") : null;
    if (anchor) later(anchor);
  });
  document.addEventListener("pointerout", (event) => {
    const anchor = event.target instanceof Element ? event.target.closest("[data-tip]") : null;
    if (anchor && !anchor.contains(event.relatedTarget)) hideTip();
  });
  document.addEventListener("focusin", (event) => {
    if (!event.target.matches?.(":focus-visible")) return;
    later(source(event.target), event.target);
  });
  document.addEventListener("focusout", hideTip);
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && owner) hideTip(); });
  document.addEventListener("scroll", hideTip, true);
  window.addEventListener("resize", hideTip);
  document.addEventListener("pointerdown", hideTip);
}
