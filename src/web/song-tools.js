// Edits of a finished song: extend it, rewrite one section or one line (keeping the music
// after it), remix its melody in a new style, and build a new beat on one of its sections.
// Extend and the section edits are retakes with overrides (acemusic/session.py, fork).
import {t, serverText} from "/i18n.js";
import {clock} from "/player.js";
import {getRegions, onRegionsChange} from "/song-wave.js";

const $ = (id) => document.getElementById(id);
let app = null;
const RATE = 48000;

const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0] % (2 ** 31 - 1);
const seedFrom = (input) => input.value === "" ? randomSeed() : Number(input.value);
const evenFrame = (seconds) => Math.floor(seconds * 25 / 2) * 2 / 25;

// A song made here, finished, with its music tokens: the only kind a retake can continue.
function editable() {
  const song = app.active();
  return Boolean(song) && song.status === "complete" && !song.options?.upload && app.modelReady();
}

// --- Lyrics as sections: each tag line and the lines under it. ---
function sections(lyrics) {
  const lines = String(lyrics || "").split("\n"), found = [];
  lines.forEach((line, index) => {
    const tag = line.trim().match(/^\[([^\]]+)\]$/);
    if (tag) found.push({tag: tag[1], name: tag[1].split(/\s+-\s+/)[0].trim(), line: index, body: []});
    else if (line.trim() && found.length) found.at(-1).body.push(index);
  });
  return {lines, found};
}
function matchingSection(found, region) {
  if (!region) return -1;
  const name = region.name.trim().toLowerCase();
  const exact = found.findIndex((section) => section.name.toLowerCase() === name);
  if (exact >= 0) return exact;
  return found.findIndex((section) => name.startsWith(section.name.toLowerCase()) || section.name.toLowerCase().startsWith(name));
}

function fillRegions(select, keep = true) {
  const previous = select.value;
  select.replaceChildren(...getRegions().map((region, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = `${region.name} · ${clock(region.start)}–${clock(region.end)}`;
    return option;
  }));
  if (keep && previous && select.querySelector(`option[value="${previous}"]`)) select.value = previous;
}
const regionOf = (select) => getRegions()[Number(select.value)];

// Lyrics without tags (an instrumental) have no section to annotate: the change then goes
// into the description the section is written from.
const NO_TAGS = "description";
function showSectionTags() {
  const song = app.active(), {found} = sections(song?.options?.lyrics);
  const select = $("section-tag");
  select.replaceChildren(...found.map((section, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = `[${section.tag}]`;
    return option;
  }));
  if (!found.length && song) {
    const option = document.createElement("option");
    option.value = NO_TAGS;
    option.textContent = t("mb.section.no_tags");
    select.append(option);
  }
  const match = matchingSection(found, regionOf($("section-region")));
  if (match >= 0) select.value = String(match);
}

function showLyricLines() {
  const song = app.active(), {lines, found} = sections(song?.options?.lyrics);
  const match = matchingSection(found, regionOf($("lyric-region")));
  const indexes = match >= 0 ? found[match].body : lines.map((line, index) => index).filter((index) => lines[index].trim() && !/^\[[^\]]+\]$/.test(lines[index].trim()));
  $("lyric-line").replaceChildren(...indexes.map((index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = lines[index].trim();
    return option;
  }));
  $("lyric-new").value = lines[Number($("lyric-line").value)]?.trim() || "";
}

export function showSongTools() {
  if (!app) return;
  const song = app.active(), ready = editable(), regions = getRegions();
  for (const id of ["section-region", "lyric-region", "sample-region"]) fillRegions($(id));
  $("section-need").hidden = regions.length > 0;
  $("extend-go").disabled = !ready;
  $("section-go").disabled = !ready || !regions.length || !$("section-tag").options.length;
  $("lyric-go").disabled = !ready || !regions.length || !$("lyric-line").options.length;
  $("remix-go").disabled = !song || song.status !== "complete" || !app.modelReady();
  $("sample-go").disabled = !song || song.status !== "complete" || !regions.length || !app.modelReady();
  $("send-daw").disabled = !song || !["complete", "stopped"].includes(song.status);
  $("extend-drop-label").hidden = !song?.options?.abc;
}

function refreshLists() {
  showSectionTags();
  showLyricLines();
  showSongTools();
}

// --- Waiting for a song the service is generating. ---
async function finished(id) {
  for (;;) {
    const version = await (await app.api(`/api/sessions/${id}`)).json();
    if (["complete", "stopped", "failed", "paused"].includes(version.status)) return version;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

// --- Extend: continue from the end or the cut point with a longer plan. ---
async function extend() {
  const song = app.active();
  if (!editable()) return;
  const end = app.frontier();
  const from = document.querySelector('input[name="extend-from"]:checked').value;
  const cut = evenFrame(from === "end" ? end : Math.min(end, Number($("cut").value) || 0));
  const added = Math.max(5, Number($("extend-seconds").value) || 30);
  const duration = Math.round((cut + added) * 100) / 100;
  if (duration > 600) { app.error(t("mb.extend.too_long")); return; }
  const overrides = {duration};
  const extra = $("extend-lyrics").value.trim();
  if (extra) overrides.lyrics = `${String(song.options.lyrics || "").trim()}\n\n${extra}`.trim();
  const caption = $("extend-caption").value.trim();
  if (caption) overrides.caption = caption;
  if ($("extend-drop").checked && song.options.abc) overrides.drop_score = true;
  try {
    app.error("");
    const branch = await (await app.api(`/api/sessions/${song.id}/retake`, {seconds: cut, seed: seedFrom($("extend-seed")), overrides})).json();
    app.openVersion(branch, true);
    app.loadHistory();
  } catch (e) { app.error(e.message); }
}

// --- Section edits: several candidates, one after another (the service runs one retake at a time). ---
let candidates = [];
function showCandidates(current) {
  const list = $("candidates");
  list.replaceChildren(...candidates.map((id, index) => {
    const item = document.createElement("li"), name = document.createElement("span");
    const listen = document.createElement("button"), keep = document.createElement("button");
    item.dataset.current = String(id === current);
    name.textContent = t("mb.cand.item", {n: index + 1});
    listen.type = keep.type = "button";
    listen.textContent = t("mb.cand.open");
    listen.onclick = () => app.playSong(id);
    keep.textContent = t("mb.cand.keep");
    keep.onclick = () => keepCandidate(id);
    item.append(name, listen, keep);
    return item;
  }));
  $("candidates-box").hidden = !candidates.length;
}
async function keepCandidate(id) {
  try {
    for (const other of candidates.filter((item) => item !== id)) await app.changeLibrary("delete_song", {id: other});
    candidates = [id];
    showCandidates(id);
    $("candidates-progress").textContent = t("mb.cand.kept");
    if (app.active()?.id !== id) app.playSong(id);
  } catch (e) { app.error(e.message); }
}
async function runCandidates(source, body, count) {
  candidates = [];
  $("candidates-box").hidden = false;
  for (let n = 1; n <= count; n++) {
    $("candidates-progress").textContent = t("mb.cand.progress", {n, total: count});
    const branch = await (await app.api(`/api/sessions/${source.id}/retake`, {...body, seed: randomSeed()})).json();
    candidates.push(branch.id);
    app.openVersion(branch, true);
    showCandidates(branch.id);
    app.loadHistory();
    const done = await finished(branch.id);
    if (done.status === "failed") break;
  }
  $("candidates-progress").textContent = "";
  showCandidates(app.active()?.id);
}

function sectionRequest(song, region, lyrics, caption) {
  const overrides = {end_seconds: evenFrame(region.end), lyrics};
  if (caption) overrides.caption = caption;
  return {seconds: evenFrame(region.start), overrides};
}

async function rewriteSection() {
  const song = app.active(), region = regionOf($("section-region"));
  if (!editable() || !region) return;
  const {lines, found} = sections(song.options.lyrics);
  const change = $("section-change").value.trim();
  const base = String(song.options.caption || "").replace(/[,.\s]+$/, "");
  if ($("section-tag").value === NO_TAGS) {
    if (!change) { app.error(t("mb.section.nochange")); return; }
    try {
      app.error("");
      await runCandidates(song, sectionRequest(song, region, song.options.lyrics || "", `${base}, ${change}`), Number($("section-count").value) || 1);
    } catch (e) { app.error(e.message); $("candidates-progress").textContent = ""; }
    return;
  }
  const section = found[Number($("section-tag").value)];
  const newLines = $("section-lines").value.split("\n").map((line) => line.trim()).filter(Boolean);
  if (!section) { app.error(t("mb.section.need")); return; }
  const next = [...lines];
  if (change) next[section.line] = `[${section.name} - ${change}]`;
  if (newLines.length) {
    // The new lines take the place of the section's lines.
    const body = section.body;
    if (body.length) { next.splice(body[0], body.at(-1) - body[0] + 1, ...newLines); }
    else next.splice(section.line + 1, 0, ...newLines);
  }
  const lyrics = next.join("\n");
  if (lyrics === lines.join("\n")) { app.error(t("mb.section.nochange")); return; }
  let caption = "";
  if (change && $("section-caption").checked) caption = `${base}, ${change}`;
  try {
    app.error("");
    await runCandidates(song, sectionRequest(song, region, lyrics, caption), Number($("section-count").value) || 1);
  } catch (e) { app.error(e.message); $("candidates-progress").textContent = ""; }
}

async function replaceLyric() {
  const song = app.active(), region = regionOf($("lyric-region"));
  if (!editable() || !region) return;
  const {lines} = sections(song.options.lyrics);
  const index = Number($("lyric-line").value), text = $("lyric-new").value.trim();
  if (!text || text === lines[index]?.trim()) { app.error(t("mb.lyric.same")); return; }
  const next = [...lines];
  next[index] = text;
  try {
    app.error("");
    await runCandidates(song, sectionRequest(song, region, next.join("\n"), ""), Number($("lyric-count").value) || 1);
  } catch (e) { app.error(e.message); $("candidates-progress").textContent = ""; }
}

// --- Remix: the song's own score (or SheetSage2's) followed in a new style. ---
async function remix() {
  const song = app.active();
  if (!song) return;
  try {
    app.error("");
    $("remix-progress").textContent = t("cover.transcribing");
    const result = await app.songScore(song.id, remix);
    $("remix-progress").textContent = "";
    if (!result) return;
    const body = {
      caption: $("remix-caption").value.trim() || song.options.caption,
      lyrics: $("remix-lyrics").value.trim() || song.options.lyrics || "",
      score: result.abc, abc: true, music: true, streaming: true,
      duration: Math.round(result.seconds * 100) / 100, workspace: app.workspace(),
    };
    const version = await (await app.api("/api/sessions", body)).json();
    app.openVersion(version, true);
    app.loadHistory();
  } catch (e) { $("remix-progress").textContent = ""; app.error(e.message); }
}

// --- Sample a section: a new instrumental at the song's tempo and key, with the section looped over it. ---
async function pcm(id, start, end) {
  const out = new Float32Array((end - start) * 2);
  for (let from = start; from < end; from += 30 * RATE) {
    const to = Math.min(end, from + 30 * RATE);
    const response = await app.api(`/api/sessions/${id}/pcm?start=${from}&end=${to}&mix=track`);
    out.set(new Float32Array(await response.arrayBuffer()), (from - start) * 2);
  }
  return out;
}

export function wavFile(samples, channels, rate) {
  // 24-bit PCM: the precision the service's own WAV export uses.
  const frames = samples.length / channels, bytes = frames * channels * 3;
  const buffer = new ArrayBuffer(44 + bytes), view = new DataView(buffer);
  const text = (offset, value) => [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + bytes, true); text(8, "WAVE"); text(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels * 3, true); view.setUint16(32, channels * 3, true);
  view.setUint16(34, 24, true); text(36, "data"); view.setUint32(40, bytes, true);
  for (let i = 0, offset = 44; i < samples.length; i++, offset += 3) {
    const value = Math.round(Math.max(-1, Math.min(1, samples[i])) * 8388607);
    view.setUint8(offset, value & 255); view.setUint8(offset + 1, (value >> 8) & 255); view.setUint8(offset + 2, (value >> 16) & 255);
  }
  return new Blob([buffer], {type: "audio/wav"});
}

async function upload(blob, filename) {
  const response = await fetch("/api/library/upload", {method: "POST", body: blob, headers: {
    "Content-Type": "audio/wav", "X-Filename": encodeURIComponent(filename), "X-Workspace": encodeURIComponent(app.workspace() || "default")}});
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || t("error.request", {status: response.status}));
  return response.json();
}

async function sample() {
  const song = app.active(), region = regionOf($("sample-region"));
  if (!song || !region) return;
  const metadata = app.metadata(), note = $("remix-progress");
  const length = region.end - region.start;
  try {
    app.error("");
    note.textContent = t("mb.sample.step.generate");
    const beat = {
      caption: `${($("sample-caption").value.trim() || song.options.caption).replace(/[,.\s]+$/, "")}, instrumental`,
      lyrics: "", abc: false, music: true, streaming: true, workspace: app.workspace(),
      duration: Math.round(Math.min(180, Math.max(30, length * 8))),
    };
    for (const name of ["bpm", "keyscale", "timesignature"]) if (metadata[name] != null && metadata[name] !== "") beat[name] = metadata[name];
    const created = await (await app.api("/api/sessions", beat)).json();
    app.loadHistory();
    const done = await finished(created.id);
    if (done.status !== "complete") throw new Error(t("mb.sample.failed"));
    note.textContent = t("mb.sample.step.mix");
    const events = await (await app.api(`/api/sessions/${created.id}/events?since=0`)).json();
    let total = 0;
    for (let since = 0, page = events; ; ) {
      for (const event of page.events) { since = event.seq; if (event.event === "audio") total = Math.max(total, event.end); }
      if (page.events.length < 256) break;
      page = await (await app.api(`/api/sessions/${created.id}/events?since=${since}`)).json();
    }
    const bed = await pcm(created.id, 0, total);
    const loop = await pcm(song.id, Math.round(region.start * RATE), Math.round(region.end * RATE));
    const level = Number($("sample-level").value) / 100, frames = loop.length / 2, fade = Math.min(240, frames >> 2);
    for (let i = 0; i < bed.length / 2; i++) {
      const j = i % frames, edge = Math.min(1, j / fade, (frames - 1 - j) / fade);
      bed[2 * i] += level * edge * loop[2 * j];
      bed[2 * i + 1] += level * edge * loop[2 * j + 1];
    }
    let peak = 0;
    for (const value of bed) peak = Math.max(peak, Math.abs(value));
    if (peak > 0.98) for (let i = 0; i < bed.length; i++) bed[i] *= 0.98 / peak;
    note.textContent = t("mb.sample.step.upload");
    const title = `${song.song?.title || "Sample"} - ${region.name}`;
    const version = await upload(wavFile(bed, 2, RATE), `${title}.wav`);
    note.textContent = t("mb.sample.done");
    app.loadHistory();
    app.openVersion(version);
  } catch (e) { note.textContent = ""; app.error(serverText(e.message)); }
}

// --- Uploads: a video's sound is decoded here and sent as WAV. ---
const VIDEO = /\.(mp4|m4v|mov|webm|mkv)$/i;
export async function prepareUpload(file) {
  if (!file.type.startsWith("video/") && !VIDEO.test(file.name)) return file;
  $("upload-note").textContent = t("mb.upload.decoding", {name: file.name});
  const context = new OfflineAudioContext(2, RATE, RATE);
  const audio = await context.decodeAudioData(await file.arrayBuffer());
  const left = audio.getChannelData(0), right = audio.numberOfChannels > 1 ? audio.getChannelData(1) : left;
  const samples = new Float32Array(audio.length * 2);
  for (let i = 0; i < audio.length; i++) { samples[2 * i] = left[i]; samples[2 * i + 1] = right[i]; }
  $("upload-note").textContent = "";
  return new File([wavFile(samples, 2, audio.sampleRate)], file.name.replace(/\.[^.]+$/, "") + ".wav", {type: "audio/wav"});
}
// After an upload: the song can be covered right away.
export function offerCover(version) {
  const note = $("upload-note"), button = document.createElement("button"), text = document.createElement("span");
  text.textContent = t("mb.upload.cover_hint");
  button.type = "button";
  button.textContent = t("mb.upload.reference");
  button.onclick = () => {
    note.replaceChildren();
    app.setReference({id: version.id, title: version.song?.title || "", seconds: (version.samples || 0) / RATE});
  };
  note.replaceChildren(text, button);
}

export function setupSongTools(context) {
  app = context;
  $("extend-go").onclick = extend;
  $("section-go").onclick = rewriteSection;
  $("lyric-go").onclick = replaceLyric;
  $("remix-go").onclick = remix;
  $("sample-go").onclick = sample;
  $("section-region").onchange = showSectionTags;
  $("lyric-region").onchange = showLyricLines;
  $("lyric-line").onchange = () => {
    const {lines} = sections(app.active()?.options?.lyrics);
    $("lyric-new").value = lines[Number($("lyric-line").value)]?.trim() || "";
  };
  onRegionsChange(refreshLists);
}

// The candidate list stays with its candidates: shown while one of them is the current song.
export function songChanged() {
  if (!app) return;
  const id = app.active()?.id;
  if (candidates.includes(id)) showCandidates(id);
  else if (!$("candidates-progress").textContent) $("candidates-box").hidden = true;
  refreshLists();
}
