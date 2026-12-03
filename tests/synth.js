/* Generador de pistas sintéticas para pruebas (Node). */
'use strict';

function makeRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 - 0.5; };
}

const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

/**
 * Pista de prueba: bombo en cada tiempo, hi-hat a contratiempo, acordes (con bajo).
 * structure: array de secciones { bars, kick, chords } que se repite según la progresión.
 */
function synthTrack({ sr = 22050, bpm = 128, progression, structure, seed = 1 }) {
  const beat = 60 / bpm, bar = beat * 4;
  const totalBars = structure.reduce((a, s) => a + s.bars, 0);
  const len = Math.ceil(totalBars * bar * sr) + sr;
  const x = new Float32Array(len);
  const rnd = makeRng(seed);
  let barIdx = 0;
  for (const sec of structure) {
    for (let b = 0; b < sec.bars; b++, barIdx++) {
      const t0 = barIdx * bar;
      const chord = progression[barIdx % progression.length];
      if (sec.chords) {
        const n0 = Math.floor(t0 * sr), n1 = Math.floor((t0 + bar) * sr);
        for (let n = n0; n < n1; n++) {
          const t = (n - n0) / sr;
          const env = Math.min(1, t * 40) * Math.min(1, (n1 - n) / sr * 40);
          let v = 0;
          for (const m of chord) {
            const f = midiHz(m);
            v += 0.08 * (Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(4 * Math.PI * f * t) + 0.2 * Math.sin(6 * Math.PI * f * t));
          }
          const bf = midiHz(chord[0] - 12);
          v += 0.12 * Math.sin(2 * Math.PI * bf * t);
          x[n] += v * env;
        }
      }
      for (let k = 0; k < 4; k++) {
        const tb = t0 + k * beat;
        if (sec.kick) {
          const n0 = Math.floor(tb * sr);
          for (let i = 0; i < 0.25 * sr && n0 + i < len; i++) {
            const t = i / sr;
            const f = 50 + 100 * Math.exp(-t * 30);
            x[n0 + i] += 0.6 * Math.exp(-t * 12) * Math.sin(2 * Math.PI * f * t);
          }
        }
        if (sec.hats !== false) {
          const n0 = Math.floor((tb + beat / 2) * sr);
          for (let i = 0; i < 0.05 * sr && n0 + i < len; i++) x[n0 + i] += 0.15 * Math.exp(-i / sr * 80) * rnd();
        }
      }
    }
  }
  return x;
}

function toWav(x, sr) {
  const buf = Buffer.alloc(44 + x.length * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + x.length * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(x.length * 2, 40);
  for (let i = 0; i < x.length; i++) buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(x[i] * 20000))), 44 + i * 2);
  return buf;
}

// Progresiones de prueba
const A_MINOR = [[57, 60, 64], [62, 65, 69], [64, 68, 71], [57, 60, 64]]; // Am Dm E Am
const E_MAJOR = [[52, 56, 59], [57, 61, 64], [59, 63, 66], [52, 56, 59]]; // E A B E
const F_MINOR = [[53, 56, 60], [58, 61, 65], [48, 52, 55], [53, 56, 60]]; // Fm Bbm C Fm

const EDM_STRUCTURE = [
  { bars: 8, kick: true, chords: false },
  { bars: 16, kick: true, chords: true },
  { bars: 8, kick: false, chords: true, hats: false },
  { bars: 16, kick: true, chords: true }
];

module.exports = { synthTrack, toWav, A_MINOR, E_MAJOR, F_MINOR, EDM_STRUCTURE };
