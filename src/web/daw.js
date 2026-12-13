// "Send to DAW": one zip with the song as a WAV named with its tempo and key (Fender Studio
// Pro and most DAWs read the BPM from the name), a MIDI file of its score with tempo and a
// marker per section, and notes with everything the song was made from.
import {t} from "/i18n.js";

const $ = (id) => document.getElementById(id);

const safe = (text) => String(text || "song").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "").trim().replace(/\s+/g, "_").slice(0, 80) || "song";
const keyName = (key) => String(key || "").replace("♭", "b").replace("♯", "#").trim().replace(/\s+/g, "-");
const clock = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}`;

// --- MIDI ---
function vlq(value) {
  const bytes = [value & 0x7f];
  while ((value >>= 7)) bytes.unshift((value & 0x7f) | 0x80);
  return bytes;
}
const ascii = (text) => [...new TextEncoder().encode(text)];
function track(events) {
  const body = [...events.flat(), 0x00, 0xff, 0x2f, 0x00];
  const length = body.length;
  return [...ascii("MTrk"), (length >>> 24) & 255, (length >>> 16) & 255, (length >>> 8) & 255, length & 255, ...body];
}
function meta(type, data) { return [0xff, type, ...vlq(data.length), ...data]; }

// Section markers at their time in ticks; events are kept in time order with delta times.
function markerEvents(regions, bpm, division) {
  let last = 0;
  const events = [meta(0x03, ascii("Sections"))].map((event) => [0x00, ...event]);
  for (const region of [...regions].sort((a, b) => a.start - b.start)) {
    const tick = Math.round(region.start * bpm / 60 * division);
    events.push([...vlq(Math.max(0, tick - last)), ...meta(0x06, ascii(region.name))]);
    last = Math.max(last, tick);
  }
  return events;
}

function scoreMidi(abc) {
  if (!abc || typeof ABCJS === "undefined") return null;
  try {
    const result = ABCJS.synth.getMidiFile(abc, {midiOutputType: "binary"});
    const bytes = Array.isArray(result) ? result[0] : result;
    return bytes instanceof Uint8Array && bytes.length > 14 ? bytes : null;
  } catch { return null; }
}

function midiFile(abc, regions, metadata) {
  const bpm = Number(metadata.bpm) || 120;
  const score = scoreMidi(abc);
  if (score) {
    // Add the markers as one more track; the file becomes format 1.
    const view = new DataView(score.buffer, score.byteOffset, score.byteLength);
    const division = view.getUint16(12);
    const tracks = view.getUint16(10);
    const head = [...score.slice(0, 14)];
    head[8] = 0; head[9] = 1;
    head[10] = ((tracks + 1) >> 8) & 255; head[11] = (tracks + 1) & 255;
    const markers = division & 0x8000 ? [] : track(markerEvents(regions, bpm, division));
    if (!markers.length) return {bytes: score, score: true};
    return {bytes: new Uint8Array([...head, ...score.slice(14), ...markers]), score: true};
  }
  // No score: a tempo map with the metre and the section markers.
  const division = 480, tempo = Math.round(60_000_000 / bpm);
  const beats = Number(metadata.timesignature) || 4;
  const [numerator, denominator] = beats === 6 ? [6, 3] : [beats, 2];
  const events = [
    [0x00, ...meta(0x51, [(tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255])],
    [0x00, ...meta(0x58, [numerator, denominator, 24, 8])],
    ...markerEvents(regions, bpm, division).slice(1),
  ];
  const head = [...ascii("MThd"), 0, 0, 0, 6, 0, 0, 0, 1, (division >> 8) & 255, division & 255];
  return {bytes: new Uint8Array([...head, ...track(events)]), score: false};
}

// --- Zip, stored (no compression): audio does not shrink, and no library is needed. ---
const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
export function zip(files) {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [], central = [];
  let offset = 0;
  for (const file of files) {
    const name = new TextEncoder().encode(file.name), data = file.data, crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint16(10, time, true); local.setUint16(12, date, true); local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, name.length, true);
    parts.push(local.buffer, name, data);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true); entry.setUint16(4, 20, true); entry.setUint16(6, 20, true); entry.setUint16(8, 0x0800, true);
    entry.setUint16(12, time, true); entry.setUint16(14, date, true); entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true); entry.setUint32(24, data.length, true); entry.setUint16(28, name.length, true);
    entry.setUint32(42, offset, true);
    central.push(entry.buffer, name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((sum, part) => sum + part.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], {type: "application/zip"});
}

function notes(song, metadata, regions, score) {
  const o = song.options || {};
  const lines = [
    song.song?.title || "",
    "",
    `Tempo: ${metadata.bpm ?? "?"} BPM`,
    `Key: ${metadata.keyscale ?? "?"}`,
    `Metre: ${metadata.timesignature ? (Number(metadata.timesignature) === 6 ? "6/8" : `${metadata.timesignature}/4`) : "?"}`,
    `Length: ${metadata.duration ?? "?"} s`,
    `Seed: ${o.seed ?? "?"}`,
    "",
    "Sections:",
    ...(regions.length ? regions.map((r) => `  ${clock(r.start)} - ${clock(r.end)}  ${r.name}`) : ["  (none marked)"]),
    "",
    score ? "MIDI: melody and chords from the song's score, with tempo and section markers."
      : "MIDI: tempo and section markers only (this song has no score: make it with Score + audio, or press Cover to transcribe it).",
    "",
    "Description:",
    o.caption || "",
    "",
    "Lyrics:",
    o.lyrics || "(instrumental)",
    "",
  ];
  return new TextEncoder().encode(lines.join("\r\n"));
}

export async function sendToDaw({song, metadata, regions, abc, api}) {
  const note = $("daw-note");
  note.textContent = t("mb.daw.working");
  try {
    const bpm = metadata.bpm ? `_${Math.round(Number(metadata.bpm))}bpm` : "";
    const key = metadata.keyscale ? `_${keyName(metadata.keyscale)}` : "";
    const base = safe(song.song?.title);
    const audio = new Uint8Array(await (await api(`/api/sessions/${song.id}/wav`)).arrayBuffer());
    const midi = midiFile(abc, regions, metadata);
    const files = [
      {name: `${base}${bpm}${key}.wav`, data: audio},
      {name: `${base}${bpm}.mid`, data: midi.bytes},
      {name: `${base}_notes.txt`, data: notes(song, metadata, regions, midi.score)},
    ];
    const name = `${base}${bpm}${key}.zip`;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(zip(files));
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    note.textContent = t("mb.daw.done", {name}) + (midi.score ? "" : ` ${t("mb.daw.noscore")}`);
  } catch (error) {
    note.textContent = error.message;
  }
}
