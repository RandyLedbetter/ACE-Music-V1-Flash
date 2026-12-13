// The current song's waveform with its bar grid and the sections the listener marks on it.
// Sections are kept per song in this browser; the edit tools read them.
import {t} from "/i18n.js";
import {cssColor} from "/theme.js";
import {clock} from "/player.js";

const $ = (id) => document.getElementById(id);
let song = null;           // {id, lyrics}
let player = null, seek = () => {};
let metadata = {};
let regions = [];
let drag = null;
const listeners = new Set();

const key = (id) => `mb-regions:${id}`;
function load(id) {
  try { return JSON.parse(localStorage.getItem(key(id)) || "[]").filter((r) => r.end > r.start); }
  catch { return []; }
}
function save() {
  if (!song) return;
  try { localStorage.setItem(key(song.id), JSON.stringify(regions)); } catch { /* storage may be unavailable */ }
  listeners.forEach((listener) => listener(regions));
}

export function getRegions() { return regions; }
export function onRegionsChange(listener) { listeners.add(listener); }

// A retake starts with the sections of the song it came from.
export function inheritRegions(source, branch) {
  if (load(branch).length) return;
  const parent = load(source);
  if (!parent.length) return;
  try { localStorage.setItem(key(branch), JSON.stringify(parent)); } catch { /* storage may be unavailable */ }
  if (song?.id === branch) { regions = parent; render(); save(); }
}

// Bars from the plan: the tempo counts quarter notes, and a metre of 6 is 6/8 (three quarters).
export function barSeconds(values = metadata) {
  const bpm = Number(values.bpm), beats = Number(values.timesignature);
  if (!(bpm > 0) || !(beats > 0)) return 0;
  return 60 / bpm * (beats === 6 ? 3 : beats);
}
function beatSeconds() {
  const bar = barSeconds(), beats = Number(metadata.timesignature);
  return bar ? bar / (beats === 6 ? 3 : beats) : 0;
}

function duration() { return player ? Math.max(1, player.frontier) : 1; }
// A cut lands on a whole music token pair (80 ms); with a known tempo, on the nearest bar
// (Shift: beat).
function snap(seconds, fine) {
  const step = fine ? beatSeconds() : barSeconds();
  let value = step ? Math.round(seconds / step) * step : seconds;
  value = Math.max(0, Math.min(duration(), value));
  return Math.floor(value * 25 / 2) * 2 / 25;
}

// Section names follow the lyrics' tags in order, so the edit tools find the matching tag.
function tagNames() {
  return String(song?.lyrics || "").split("\n").map((line) => line.trim().match(/^\[([^\]]+)\]$/)?.[1])
    .filter(Boolean).map((tag) => tag.split(/\s+-\s+/)[0].trim());
}
function nextName() {
  const names = tagNames(), used = new Set(regions.map((r) => r.name));
  return names.find((name) => !used.has(name)) || t("mb.region.name", {n: regions.length + 1});
}

// Playback moves the position many times a second: one paint per frame is enough.
let pending = 0;
export function draw() {
  if (!pending) pending = requestAnimationFrame(() => { pending = 0; paint(); });
}

function paint() {
  const canvas = $("song-wave-canvas");
  if (!canvas || $("song-wave").hidden) return;
  const ratio = devicePixelRatio, width = Math.round(canvas.clientWidth * ratio), height = Math.round(canvas.clientHeight * ratio);
  if (!width || !height) return;
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  const c = canvas.getContext("2d");
  c.clearRect(0, 0, width, height);
  const total = duration(), x = (seconds) => seconds / total * width;
  const bar = barSeconds();
  if (bar && total / bar < 400) {
    c.fillStyle = cssColor("--bar-line", "rgba(255,255,255,.07)");
    for (let s = 0; s <= total; s += bar) c.fillRect(Math.round(x(s)), 0, Math.max(1, ratio), height);
  }
  for (const region of regions) {
    c.fillStyle = cssColor("--region", "rgba(255,143,63,.16)");
    c.fillRect(x(region.start), 0, x(region.end) - x(region.start), height);
    c.fillStyle = cssColor("--region-edge", "rgba(255,143,63,.8)");
    c.fillRect(x(region.start), 0, Math.max(1, ratio * 1.5), height);
    c.fillRect(x(region.end) - ratio * 1.5, 0, Math.max(1, ratio * 1.5), height);
    c.font = `${11 * ratio}px system-ui,sans-serif`;
    c.fillText(region.name, x(region.start) + 5 * ratio, 13 * ratio, Math.max(0, x(region.end) - x(region.start) - 8 * ratio));
  }
  const peaks = player?.peaks || [];
  const bars = Math.max(1, Math.floor(width / (3 * ratio)));
  const played = cssColor("--wave-played", "#f6f6f6"), rest = cssColor("--wave-rest", "#3d3d3d");
  for (let i = 0; i < bars; i++) {
    const a = Math.floor(i * total * 100 / bars), b = Math.max(a + 1, Math.floor((i + 1) * total * 100 / bars));
    let peak = 0;
    for (let j = a; j < Math.min(b, peaks.length); j++) peak = Math.max(peak, peaks[j]);
    const h = Math.max(2, Math.min(height - 22 * ratio, peak * (height - 22 * ratio) * 1.3));
    c.fillStyle = i * total / bars <= player.position ? played : rest;
    c.fillRect(i * width / bars, 18 * ratio + (height - 18 * ratio - h) / 2, Math.max(1, ratio), h);
  }
  if (drag?.moved) {
    c.fillStyle = cssColor("--region", "rgba(255,143,63,.16)");
    const [a, b] = [drag.start, drag.end].sort((p, q) => p - q);
    c.fillRect(x(a), 0, x(b) - x(a), height);
  }
}

function render() {
  const list = $("regions");
  list.replaceChildren();
  if (!regions.length) {
    const empty = document.createElement("li");
    empty.className = "mb-hint";
    empty.textContent = t("mb.region.none");
    list.append(empty);
  }
  regions.forEach((region, index) => {
    const item = document.createElement("li"), name = document.createElement("input"), span = document.createElement("span");
    const play = document.createElement("button"), remove = document.createElement("button");
    item.className = "mb-region";
    name.value = region.name;
    name.setAttribute("aria-label", t("mb.section.region"));
    name.onchange = () => { region.name = name.value.trim() || region.name; save(); draw(); };
    span.className = "figures";
    span.textContent = `${clock(region.start)}–${clock(region.end)}`;
    play.type = remove.type = "button";
    play.className = "quiet";
    play.textContent = t("mb.region.play");
    play.onclick = () => seek(region.start, true);
    remove.className = "quiet";
    remove.textContent = "×";
    remove.setAttribute("aria-label", t("mb.region.delete"));
    remove.dataset.tip = "mb.region.delete";
    remove.onclick = () => { regions.splice(index, 1); save(); render(); };
    item.append(name, span, play, remove);
    list.append(item);
  });
  draw();
}

function seconds(event) {
  const box = $("wave-track").getBoundingClientRect();
  return Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * duration();
}

export function showSongWave(version, values = metadata) {
  metadata = values || {};
  const ready = Boolean(version) && player?.frontier > 0;
  const changed = version?.id !== song?.id;
  song = version ? {id: version.id, lyrics: version.options?.lyrics || ""} : null;
  $("song-wave").hidden = !ready;
  if (changed) { regions = song ? load(song.id) : []; render(); listeners.forEach((listener) => listener(regions)); }
  else draw();
}

export function setSongMetadata(values) { metadata = values || {}; draw(); }

export function setupSongWave(options) {
  player = options.player;
  seek = options.seek;
  const track = $("wave-track");
  track.addEventListener("pointerdown", (event) => {
    if (!song) return;
    try { track.setPointerCapture(event.pointerId); } catch { /* a synthetic pointer cannot be captured */ }
    drag = {start: seconds(event), end: seconds(event), x: event.clientX, moved: false};
  });
  track.addEventListener("pointermove", (event) => {
    if (!drag) return;
    drag.end = seconds(event);
    drag.moved ||= Math.abs(event.clientX - drag.x) > 4;
    draw();
  });
  track.addEventListener("pointerup", (event) => {
    if (!drag) return;
    const done = drag;
    drag = null;
    if (!done.moved) { seek(seconds(event), false); draw(); return; }
    const [a, b] = [done.start, done.end].sort((p, q) => p - q);
    const start = snap(a, event.shiftKey), end = snap(b, event.shiftKey);
    if (end - start >= 0.5) {
      regions.push({name: nextName(), start, end});
      regions.sort((p, q) => p.start - q.start);
      save();
    }
    render();
  });
  track.addEventListener("pointercancel", () => { drag = null; draw(); });
  new ResizeObserver(draw).observe(track);
  window.addEventListener("themechange", draw);
}

export function refreshSongWave() { render(); }
