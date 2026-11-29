// Soundtrack for the demo video, synthesized in code: no samples and no licensed music.
//
// A calm music bed (pad chords, bass, a plucked arpeggio, soft kick and hats from `drumsAt`) plus
// sound effects at the moments the video asks for: whooshes on transitions, impacts under the
// cold-open words, a chime when a callout lands, pops, ticks and keyboard clicks. Everything is
// deterministic (seeded noise), so the same video always gets the same audio.
//
// Clips declare their moments in a sidecar `<clip>.events.json` ([{ t, type, until? }]); the
// assembler shifts them to the clip's start in the final cut and calls soundtrack().

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { run } from './lib.mjs';

const SR = 44100;

/** Record a clip's sound moments next to it. */
export function writeEvents(clip, events) {
  writeFileSync(`${clip}.events.json`, JSON.stringify(events));
}

export function readEvents(clip) {
  const p = `${clip}.events.json`;
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : [];
}

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

const midi = (n) => 440 * 2 ** ((n - 69) / 12);

/** Stereo float buffers, added into with gain and pan. */
function bus(seconds) {
  const n = Math.ceil(seconds * SR);
  return { L: new Float32Array(n), R: new Float32Array(n), n };
}

function add(b, i, v, pan = 0) {
  if (i < 0 || i >= b.n) return;
  b.L[i] += v * Math.cos(((pan + 1) * Math.PI) / 4);
  b.R[i] += v * Math.sin(((pan + 1) * Math.PI) / 4);
}

// ── music ─────────────────────────────────────────────────────────────────────────────────

const BPM = 100;
const BEAT = 60 / BPM;
const BAR = BEAT * 4;
// A minor, F, C, G: notes as MIDI numbers.
const CHORDS = [
  { pad: [57, 60, 64], bass: 45, arp: [69, 72, 76, 72] },
  { pad: [53, 57, 60], bass: 41, arp: [65, 69, 72, 69] },
  { pad: [55, 60, 64], bass: 48, arp: [67, 72, 76, 72] },
  { pad: [55, 59, 62], bass: 43, arp: [67, 71, 74, 71] },
];

function music(b, seconds, { drumsAt = 0, level = 1 } = {}) {
  const rand = rng(7);
  const bars = Math.ceil(seconds / BAR) + 1;
  // Pad: three detuned partials per note, slow attack, overlapping release.
  const pad = bus(seconds);
  for (let k = 0; k < bars; k++) {
    const chord = CHORDS[k % CHORDS.length];
    const t0 = k * BAR;
    const end = Math.min(seconds, t0 + BAR + 0.8);
    for (let i = Math.floor(t0 * SR); i < end * SR && i < pad.n; i++) {
      const t = i / SR - t0;
      const env = Math.min(1, t / 0.5) * (t > BAR ? Math.max(0, 1 - (t - BAR) / 0.8) : 1);
      let l = 0;
      let r = 0;
      for (const note of chord.pad) {
        const f = midi(note);
        const ph = 2 * Math.PI * f * (i / SR);
        const tone = (d) => Math.sin(ph * d) + 0.35 * Math.sin(2 * ph * d) + 0.12 * Math.sin(3 * ph * d);
        l += tone(0.997);
        r += tone(1.003);
      }
      pad.L[i] += 0.022 * env * l;
      pad.R[i] += 0.022 * env * r;
    }
  }
  // Soften the pad with a one-pole low-pass, then mix it in.
  for (const ch of ['L', 'R']) {
    let y = 0;
    const a = 1 - Math.exp((-2 * Math.PI * 1400) / SR);
    for (let i = 0; i < pad.n; i++) {
      y += a * (pad[ch][i] - y);
      b[ch][i] += y * level;
    }
  }
  // Arpeggio: plucked eighth notes over the chord tones, alternating sides.
  const eighth = BEAT / 2;
  for (let e = 0; e * eighth < seconds; e++) {
    const chord = CHORDS[Math.floor((e * eighth) / BAR) % CHORDS.length];
    const f = midi(chord.arp[e % 4]);
    const start = Math.floor(e * eighth * SR);
    const pan = e % 2 ? 0.35 : -0.35;
    // Fade the arpeggio in over the first two bars.
    const fade = Math.min(1, (e * eighth) / (2 * BAR));
    for (let j = 0; j < 0.5 * SR; j++) {
      const t = j / SR;
      const v = 0.035 * fade * Math.exp(-t / 0.16) * (Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t));
      add(b, start + j, v * level, pan);
    }
  }
  // Bass on beats 1 and 3; kick on 1 and 3, hats on the off-beats, from drumsAt.
  for (let beat = 0; beat * BEAT < seconds; beat++) {
    const t0 = beat * BEAT;
    const chord = CHORDS[Math.floor(t0 / BAR) % CHORDS.length];
    const start = Math.floor(t0 * SR);
    if (beat % 2 === 0) {
      const f = midi(chord.bass);
      for (let j = 0; j < BEAT * 2 * SR; j++) {
        const t = j / SR;
        const v = 0.07 * Math.min(1, t / 0.01) * Math.exp(-t / 0.6) * (Math.sin(2 * Math.PI * f * t) + 0.2 * Math.sin(4 * Math.PI * f * t));
        add(b, start + j, v * level);
      }
    }
    if (t0 < drumsAt || t0 > seconds - 1.5) continue;
    if (beat % 2 === 0) {
      let ph = 0;
      for (let j = 0; j < 0.3 * SR; j++) {
        const t = j / SR;
        ph += (2 * Math.PI * (45 + 75 * Math.exp(-t / 0.03))) / SR;
        add(b, start + j, 0.15 * Math.exp(-t / 0.12) * Math.sin(ph) * level);
      }
    }
    // Off-beat hat: high-passed noise, very short.
    const hat = Math.floor((t0 + BEAT / 2) * SR);
    let prev = 0;
    for (let j = 0; j < 0.05 * SR; j++) {
      const n = rand() * 2 - 1;
      const hp = n - prev;
      prev = n;
      add(b, hat + j, 0.018 * Math.exp(-j / SR / 0.015) * hp * level, 0.2);
    }
  }
}

// ── sound effects ─────────────────────────────────────────────────────────────────────────

/** Noise through a band-pass whose centre sweeps up: the transition whoosh. */
function whoosh(b, t0, rand, { dur = 0.55, gain = 0.16 } = {}) {
  let low = 0;
  let band = 0;
  const start = Math.floor(t0 * SR);
  for (let j = 0; j < dur * SR; j++) {
    const x = j / (dur * SR);
    const fc = 250 * (3500 / 250) ** x;
    const f = 2 * Math.sin((Math.PI * fc) / SR);
    const n = rand() * 2 - 1;
    low += f * band;
    const high = n - low - 0.7 * band;
    band += f * high;
    const env = Math.sin(Math.PI * x) ** 2;
    add(b, start + j, gain * env * band, (x - 0.5) * 0.8);
  }
}

/** Low boom with a noise transient: under each cold-open word. */
function impact(b, t0, rand, gain = 0.4) {
  const start = Math.floor(t0 * SR);
  let ph = 0;
  for (let j = 0; j < 0.7 * SR; j++) {
    const t = j / SR;
    ph += (2 * Math.PI * (40 + 90 * Math.exp(-t / 0.05))) / SR;
    const noise = (rand() * 2 - 1) * Math.exp(-t / 0.02) * 0.4;
    add(b, start + j, gain * (Math.exp(-t / 0.25) * Math.sin(ph) + noise));
  }
}

/** Two-note bell: a callout landing. */
function chime(b, t0, gain = 0.09) {
  const start = Math.floor(t0 * SR);
  for (const [note, delay, pan] of [[88, 0, -0.2], [95, 0.07, 0.2]]) {
    const f = midi(note);
    const s = start + Math.floor(delay * SR);
    for (let j = 0; j < 1.2 * SR; j++) {
      const t = j / SR;
      const v = gain * Math.min(1, t / 0.004) * Math.exp(-t / 0.35) * (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(2 * Math.PI * f * 2.76 * t));
      add(b, s + j, v, pan);
    }
  }
}

/** Short rising blip: chips and pills popping in. */
function pop(b, t0, gain = 0.07) {
  const start = Math.floor(t0 * SR);
  let ph = 0;
  for (let j = 0; j < 0.09 * SR; j++) {
    const t = j / SR;
    ph += (2 * Math.PI * (700 + 900 * (t / 0.09))) / SR;
    add(b, start + j, gain * Math.sin((Math.PI * t) / 0.09) * Math.sin(ph));
  }
}

/** Soft tick: log lines appearing. */
function tick(b, t0, gain = 0.045) {
  const start = Math.floor(t0 * SR);
  for (let j = 0; j < 0.03 * SR; j++) {
    const t = j / SR;
    add(b, start + j, gain * Math.exp(-t / 0.006) * Math.sin(2 * Math.PI * 1800 * t), 0.15);
  }
}

/** Keyboard clicks from t0 to t1 at roughly typing speed. */
function typing(b, t0, t1, rand, gain = 0.05) {
  for (let t = t0; t < t1; t += 0.035 + rand() * 0.05) {
    const start = Math.floor(t * SR);
    const g = gain * (0.6 + 0.4 * rand());
    let prev = 0;
    for (let j = 0; j < 0.012 * SR; j++) {
      const n = rand() * 2 - 1;
      const hp = n - prev;
      prev = n;
      add(b, start + j, g * Math.exp(-j / SR / 0.003) * hp, (rand() - 0.5) * 0.3);
    }
  }
}

/**
 * Render the soundtrack and mux it into `video`, writing `out`. events: [{ t, type, until? }]
 * with types whoosh, impact, chime, pop, tick, typing.
 */
export async function soundtrack({ video, out, duration, events, wav, drumsAt = 0, musicLevel = 1 }) {
  const b = bus(duration);
  music(b, duration, { drumsAt, level: musicLevel });
  const rand = rng(42);
  for (const e of events) {
    if (e.t < 0 || e.t > duration) continue;
    if (e.type === 'whoosh') whoosh(b, e.t, rand);
    else if (e.type === 'impact') impact(b, e.t, rand);
    else if (e.type === 'chime') chime(b, e.t);
    else if (e.type === 'pop') pop(b, e.t);
    else if (e.type === 'tick') tick(b, e.t);
    else if (e.type === 'typing') typing(b, e.t, Math.min(e.until ?? e.t + 1, duration), rand);
  }
  // Fade in and out, then write 16-bit stereo PCM.
  const fadeIn = 0.3 * SR;
  const fadeOut = 2.5 * SR;
  let peak = 0;
  for (let i = 0; i < b.n; i++) {
    const g = Math.min(1, i / fadeIn, (b.n - i) / fadeOut);
    b.L[i] *= g;
    b.R[i] *= g;
    peak = Math.max(peak, Math.abs(b.L[i]), Math.abs(b.R[i]));
  }
  const norm = peak > 0 ? 0.89 / peak : 1;
  const data = Buffer.alloc(b.n * 4);
  for (let i = 0; i < b.n; i++) {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, b.L[i] * norm)) * 32767), i * 4);
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, b.R[i] * norm)) * 32767), i * 4 + 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(SR, 24);
  header.writeUInt32LE(SR * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(wav, Buffer.concat([header, data]));
  await run('ffmpeg', [
    '-y', '-loglevel', 'error', '-i', video, '-i', wav, '-map', '0:v', '-map', '1:a', '-c:v', 'copy',
    '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '48000', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', out,
  ]);
  return out;
}
