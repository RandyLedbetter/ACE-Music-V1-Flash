// Create's simple controls: duration (auto or custom), vocal, the three style sliders, Max
// Mode, My Taste and vibes. They write the form's own fields (Advanced and Expert stay the
// source of truth) and adjust the request when Generate is pressed.
import {t} from "/i18n.js";
import {LOOP_CAPTION, loopBarsSetting} from "/loop.js";

const $ = (id) => document.getElementById(id);
const form = () => $("form");
const field = (name) => form().elements.namedItem(name);

// Each slider sets sampling fields along a curve through three points: 0, 50 (the evaluated
// defaults) and 100.
const SLIDERS = {
  weirdness: {
    "sampling.music.temperature": [0.8, 1.0, 1.25, 2],
    "sampling.music.top_k": [50, 100, 250, 0],
    "sampling.music.top_p": [0.9, 0.95, 0.99, 2],
  },
  influence: {
    "sampling.plan.temperature": [1.3, 1.0, 0.6, 2],
    "sampling.plan.top_k": [60, 30, 10, 0],
  },
  variety: {
    "sampling.abc.temperature": [0.5, 0.7, 1.0, 2],
    "sampling.music.penalty": [1.1, 1.2, 1.35, 3],
  },
};
// Where the audio backend has guidance, Style influence above 50 also raises it.
const GUIDANCE = [1, 1, 3, 1];

function along([low, mid, high, digits], position) {
  const value = position <= 50 ? low + (mid - low) * position / 50 : mid + (high - mid) * (position - 50) / 50;
  return Number(value.toFixed(digits));
}

function sliderInput(name) { return $(`slider-${name}`).querySelector("input"); }

function targets(name, position) {
  const values = Object.fromEntries(Object.entries(SLIDERS[name]).map(([key, curve]) => [key, along(curve, position)]));
  if (name === "influence" && guidanceAvailable()) values.cfg_scale = along(GUIDANCE, position);
  return values;
}

function guidanceAvailable() {
  const guidance = field("cfg_scale");
  return guidance && !guidance.disabled;
}

function showSlider(name, position, custom) {
  const row = $(`slider-${name}`), input = sliderInput(name);
  input.value = position;
  input.style.setProperty("--fill", `${position}%`);
  row.toggleAttribute("data-custom", custom);
  row.querySelector(".mb-pill").textContent = custom ? t("mb.slider.custom") : `${position}%`;
}

function writeSlider(name, position) {
  for (const [key, value] of Object.entries(targets(name, position))) {
    const input = field(key);
    if (input) input.value = value;
  }
  showSlider(name, position, false);
}

// After the fields changed by other means (Reset, Reuse inputs, typing in the table), each
// slider shows the position that gives them, or Custom.
export function syncSliders() {
  for (const name of Object.keys(SLIDERS)) {
    const matches = (position) => Object.entries(SLIDERS[name]).every(([key, curve]) => {
      const input = field(key);
      return !input || Math.abs(Number(input.value) - along(curve, position)) < 1e-6;
    });
    const current = Number(sliderInput(name).value);
    if (matches(current)) { showSlider(name, current, false); continue; }
    let found = -1;
    for (let position = 0; position <= 100 && found < 0; position++) if (matches(position)) found = position;
    showSlider(name, found < 0 ? current : found, found < 0);
  }
}

// Duration: Auto leaves the length to the model; Custom writes the target length field.
function clockText(seconds) {
  return `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;
}
function showDuration() {
  const custom = document.querySelector('input[name="duration-mode"]:checked')?.value === "custom";
  const slider = $("duration-slider");
  $("duration-custom").hidden = !custom;
  $("duration-out").textContent = clockText(Number(slider.value));
  slider.style.setProperty("--fill", `${(slider.value - slider.min) / (slider.max - slider.min) * 100}%`);
}
function writeDuration() {
  const custom = document.querySelector('input[name="duration-mode"]:checked')?.value === "custom";
  field("duration").value = custom ? $("duration-slider").value : "";
  showDuration();
}
export function syncDuration() {
  const value = Number(field("duration").value);
  const custom = field("duration").value !== "" && value > 0;
  document.querySelector(`input[name="duration-mode"][value="${custom ? "custom" : "auto"}"]`).checked = true;
  if (custom) $("duration-slider").value = Math.min(600, Math.max(30, value));
  showDuration();
}

// Max Mode: a score first and one render of the whole song, for consistency in long songs.
let beforeMax = null;
function setMaxMode(on) {
  const output = form().elements.output, streaming = field("streaming");
  if (on) {
    beforeMax = {output: output.value, streaming: streaming.checked};
    output.value = "both";
    streaming.checked = false;
  } else if (beforeMax) {
    output.value = beforeMax.output;
    streaming.checked = beforeMax.streaming;
    beforeMax = null;
  }
  form().querySelectorAll("input[name=output]").forEach((input) => input.dispatchEvent(new Event("change")));
}

// My Taste: the phrases that recur in the captions of liked songs.
let tasteTags = [];
async function loadTaste(api) {
  try {
    const page = await (await api("/api/sessions?sort=liked&offset=0")).json();
    const counts = new Map();
    for (const song of page.sessions.filter((item) => item.rating > 0)) {
      const seen = new Set();
      for (const raw of String(song.caption || "").split(/[,.;\n]+/)) {
        const phrase = raw.trim().toLowerCase();
        if (!phrase || phrase.split(/\s+/).length > 4 || phrase.length > 40 || seen.has(phrase)) continue;
        seen.add(phrase);
        counts.set(phrase, (counts.get(phrase) || 0) + 1);
      }
    }
    tasteTags = [...counts].filter(([, n]) => n > 1 || counts.size < 6).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([phrase]) => phrase);
  } catch { tasteTags = []; }
  showTaste();
}
function showTaste() {
  const on = $("my-taste").checked;
  $("taste-note").textContent = !on ? "" : tasteTags.length ? t("mb.taste.adds", {tags: tasteTags.join(", ")}) : t("mb.taste.none");
}

// Vibes: a mood as the tags of a description, added to what is written.
const VIBES = {
  "vibe.rooftop": "late-night city pop, warm Rhodes, soft synth pads, mellow bass, gentle groove, intimate vocal, neon glow",
  "vibe.sunday": "acoustic folk, fingerpicked guitar, light percussion, warm and unhurried, soft harmonies",
  "vibe.roadtrip": "upbeat indie rock, driving drums, jangly guitars, open-road energy, singalong chorus",
  "vibe.rain": "lo-fi chill, dusty drums, muted piano, vinyl crackle, rain ambience, melancholic",
  "vibe.festival": "festival EDM, big supersaw lead, four-on-the-floor kick, huge build and drop, euphoric",
  "vibe.drive": "dark synthwave, pulsing bass, gated reverb drums, retro analog synths, night drive",
  "vibe.campfire": "campfire acoustic, strummed guitar, hand claps, group vocals, warm and nostalgic",
  "vibe.boss": "epic orchestral rock, pounding drums, choir, distorted guitars, heroic brass, intense",
};
function addVibe(tags) {
  const caption = field("caption");
  const current = caption.value.trim();
  caption.value = current ? `${current.replace(/[,.\s]+$/, "")}, ${tags}` : tags;
  caption.dispatchEvent(new Event("input", {bubbles: true}));
}

// The request as Generate sends it: the voice and taste are added to the description; an
// instrumental has no lyrics.
const VOICE = {female: "female vocal", male: "male vocal", duet: "male and female duet vocals", instrumental: "instrumental"};
export function styleRequest(values) {
  const changes = {};
  let caption = String(values.caption || "").trim();
  const lower = caption.toLowerCase();
  const additions = [];
  const vocal = document.querySelector('input[name="vocal"]:checked')?.value || "";
  if (vocal && !lower.includes(VOICE[vocal])) additions.push(VOICE[vocal]);
  if (vocal === "instrumental") changes.lyrics = "";
  if ($("my-taste").checked) additions.push(...tasteTags.filter((tag) => !lower.includes(tag)));
  if ($("seamless-loop").checked) {
    if (!lower.includes("seamless loop")) additions.push(LOOP_CAPTION);
    // Room for the loop's bars, a lead-in and a bar before the end; with a fixed tempo exactly.
    if (!values.duration) {
      const bars = loopBarsSetting() || 16, bpm = Number(values.bpm);
      changes.duration = Math.min(600, Math.ceil(bpm > 0 ? (bars + 4) * 240 / bpm : (bars + 4) * 3));
    }
  }
  if (additions.length) {
    const room = 4096 - String(changes.lyrics ?? values.lyrics ?? "").length;
    const extended = `${caption.replace(/[,.\s]+$/, "")}, ${additions.join(", ")}`;
    if (extended.length <= room) caption = extended;
    changes.caption = caption;
  }
  return changes;
}

export function setupComposeStyle({api}) {
  document.querySelectorAll('input[name="duration-mode"]').forEach((input) => { input.onchange = writeDuration; });
  $("duration-slider").oninput = writeDuration;
  field("duration").addEventListener("input", syncDuration);
  syncDuration();

  for (const name of Object.keys(SLIDERS)) {
    sliderInput(name).oninput = () => writeSlider(name, Number(sliderInput(name).value));
  }
  // Typing in the sampling table moves a slider to Custom when no position gives the value.
  form().addEventListener("input", (event) => {
    if (event.target.name?.startsWith("sampling.") || event.target.name === "cfg_scale") syncSliders();
  });
  $("sampling-reset").addEventListener("click", () => setTimeout(syncSliders));
  $("reuse-inputs").addEventListener("click", () => setTimeout(() => { syncSliders(); syncDuration(); }));

  $("max-mode").onchange = () => setMaxMode($("max-mode").checked);
  $("my-taste").onchange = () => { if ($("my-taste").checked) loadTaste(api); else showTaste(); };

  const vibes = $("vibes");
  for (const [key, tags] of Object.entries(VIBES)) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.i18n = key;
    button.textContent = t(key);
    button.dataset.tip = "tip.vibes";
    button.dataset.tipText = tags;
    button.onclick = () => addVibe(tags);
    vibes.append(button);
  }
}

// Called when the sampling defaults arrive from the service and when the language changes.
export function refreshComposeStyle() {
  syncSliders();
  showDuration();
  showTaste();
}
