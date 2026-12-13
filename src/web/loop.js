// Seamless Loop. A song asked for as a loop is written as one steady groove; when it is
// finished, a whole number of bars is cut from it (after its first bars, before its last) and
// the audio just after the cut is crossfaded into the start. The loop's last sample then runs
// straight into its first: copies placed end to end on a DAW timeline play without a seam.
// The loop goes into the library as its own song.
import {t} from "/i18n.js";
import {wavFile} from "/song-tools.js";

const RATE = 48000;
const PENDING = "mb-loop-pending";
const meta = (id) => `mb-loop-meta:${id}`;

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) || "null") ?? fallback; } catch { return fallback; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage may be unavailable */ }
}

// Loop length in bars: Settings' choice, or the longest power of two that fits.
export function loopBarsSetting() { return read("mb-loop-bars", 0); }
export function setLoopBarsSetting(bars) { write("mb-loop-bars", Number(bars) || 0); }

export function loopMeta(id) { return id ? read(meta(id), null) : null; }

// What a loop request adds to the description: a steady groove that neither starts nor ends.
export const LOOP_CAPTION = "seamless loop, steady groove throughout, no intro, no outro, no fade-out";

let app = null;
const running = new Set();

export function rememberLoops(ids) {
  const pending = new Set(read(PENDING, []));
  ids.forEach((id) => pending.add(id));
  write(PENDING, [...pending]);
  ids.forEach(follow);
}
function settle(id) {
  write(PENDING, read(PENDING, []).filter((item) => item !== id));
  running.delete(id);
}

async function facts(id) {
  let since = 0, metadata = {}, samples = 0;
  for (;;) {
    const page = await (await app.api(`/api/sessions/${id}/events?since=${since}`)).json();
    for (const event of page.events) {
      since = event.seq;
      if (event.event === "metadata") metadata = {...metadata, ...event.metadata};
      if (event.event === "audio") samples = Math.max(samples, event.end);
    }
    if (page.events.length < 256) return {metadata, samples};
  }
}

async function pcm(id, start, end) {
  const out = new Float32Array((end - start) * 2);
  for (let from = start; from < end; from += 30 * RATE) {
    const to = Math.min(end, from + 30 * RATE);
    const response = await app.api(`/api/sessions/${id}/pcm?start=${from}&end=${to}&mix=track`);
    out.set(new Float32Array(await response.arrayBuffer()), (from - start) * 2);
  }
  return out;
}

// Where the loop sits in the song: start after the first bars (an opening hit is not part of
// the groove), end at least a bar before the song does, and keep one beat after the loop for
// the crossfade. Returns null when not even one bar fits.
export function loopPlan(seconds, bpm, beats, wanted = 0) {
  const quarter = 60 / bpm, perBar = beats === 6 ? 3 : beats, bar = quarter * perBar;
  const fade = Math.min(0.5, quarter);
  const choices = wanted ? [wanted] : [32, 16, 8, 4, 2, 1];
  for (const lead of [2, 1]) {
    for (const bars of choices) {
      if (lead * bar + bars * bar + fade + bar <= seconds) return {bars, bar, fade, start: lead * bar};
    }
  }
  return null;
}

// The loop: `length` frames from `audio`, with the `fade` frames after them faded into the start.
export function seamless(audio, length, fade) {
  const out = audio.slice(0, length * 2);
  for (let i = 0; i < fade; i++) {
    const w = (i + 0.5) / fade, rise = Math.sin(w * Math.PI / 2), fall = Math.cos(w * Math.PI / 2);
    out[2 * i] = audio[2 * i] * rise + audio[2 * (length + i)] * fall;
    out[2 * i + 1] = audio[2 * i + 1] * rise + audio[2 * (length + i) + 1] * fall;
  }
  return out;
}

async function makeLoop(id) {
  if (running.has(id)) return;
  running.add(id);
  const note = document.getElementById("upload-note");
  try {
    for (;;) {
      const version = await (await app.api(`/api/sessions/${id}`)).json();
      if (["failed", "stopped"].includes(version.status)) { settle(id); return; }
      if (version.status === "complete") break;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    const version = await (await app.api(`/api/sessions/${id}`)).json();
    const {metadata, samples} = await facts(id);
    const bpm = Number(metadata.bpm), beats = Number(metadata.timesignature) || 4;
    const plan = bpm > 0 ? loopPlan(samples / RATE, bpm, beats, loopBarsSetting()) || loopPlan(samples / RATE, bpm, beats) : null;
    if (!plan) { note.textContent = t("mb.loop.failed"); settle(id); return; }
    note.textContent = t("mb.loop.making");
    const start = Math.round(plan.start * RATE), length = Math.round(plan.bars * plan.bar * RATE), fade = Math.round(plan.fade * RATE);
    const loop = seamless(await pcm(id, start, start + length + fade), length, fade);
    const title = `${version.song?.title || "Loop"} (loop)`;
    const response = await fetch("/api/library/upload", {method: "POST", body: wavFile(loop, 2, RATE), headers: {
      "Content-Type": "audio/wav", "X-Filename": encodeURIComponent(`${title}.wav`),
      "X-Workspace": encodeURIComponent(version.song?.workspace || app.workspace() || "default")}});
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || t("error.request", {status: response.status}));
    const uploaded = await response.json();
    write(meta(uploaded.id), {bars: plan.bars, bpm, timesignature: beats, keyscale: metadata.keyscale || "", source: id});
    await app.api(`/api/sessions/${uploaded.id}/song`, {title, caption: version.options?.caption || ""}).catch(() => {});
    settle(id);
    app.loadHistory();
    const text = document.createElement("span"), open = document.createElement("button");
    text.textContent = t("mb.loop.done", {bars: plan.bars, bpm: Math.round(bpm * 100) / 100});
    open.type = "button";
    open.textContent = t("mb.loop.open");
    open.onclick = () => { note.replaceChildren(); app.playSong(uploaded.id); };
    note.replaceChildren(text, open);
  } catch (error) {
    running.delete(id);
    note.textContent = error.message;
  }
}
function follow(id) { if (app) makeLoop(id); }

export function setupLoops(context) {
  app = context;
  read(PENDING, []).forEach(follow);
}
