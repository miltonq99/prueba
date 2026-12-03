/* HarmoniKey — notación de tonalidades, rueda Camelot y compatibilidad armónica. */
(function (root) {
  'use strict';

  const MAJOR_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const MINOR_NAMES = ['Cm', 'C#m', 'Dm', 'Ebm', 'Em', 'Fm', 'F#m', 'Gm', 'G#m', 'Am', 'Bbm', 'Bm'];

  /** Número Camelot (1-12) y letra (A = menor, B = mayor) a partir de la tónica (0 = C) y el modo. */
  function toCamelot(pc, mode) {
    const majorPc = mode === 'minor' ? (pc + 3) % 12 : pc;
    const num = ((majorPc * 7 + 7) % 12) + 1;
    return { num, letter: mode === 'minor' ? 'A' : 'B' };
  }

  function fromCamelot(num, letter) {
    // num = ((majorPc*7+7)%12)+1  =>  majorPc*7 ≡ num-8 (mod 12); 7 es su propio inverso mod 12
    const majorPc = (((num - 8) * 7) % 12 + 12) % 12;
    if (letter === 'B') return { pc: majorPc, mode: 'major' };
    return { pc: (majorPc + 9) % 12, mode: 'minor' };
  }

  function camelotStr(pc, mode) {
    const c = toCamelot(pc, mode);
    return c.num + c.letter;
  }

  function musicalStr(pc, mode) {
    return mode === 'minor' ? MINOR_NAMES[pc] : MAJOR_NAMES[pc];
  }

  function openKeyStr(pc, mode) {
    const c = toCamelot(pc, mode);
    return (((c.num - 8 + 12) % 12) + 1) + (c.letter === 'B' ? 'd' : 'm');
  }

  function formatKey(pc, mode, notation) {
    if (pc == null || pc < 0) return '';
    switch (notation) {
      case 'musical': return musicalStr(pc, mode);
      case 'openkey': return openKeyStr(pc, mode);
      case 'both': return camelotStr(pc, mode) + ' / ' + musicalStr(pc, mode);
      default: return camelotStr(pc, mode);
    }
  }

  /** Interpreta una tonalidad escrita en un tag (Camelot, Open Key o musical). */
  function parseKey(text) {
    if (!text) return null;
    const t = String(text).trim();
    let m = t.match(/^(1[0-2]|[1-9])\s*([ABab])\b/);
    if (m) return fromCamelot(+m[1], m[2].toUpperCase());
    m = t.match(/^(1[0-2]|[1-9])\s*([dmDM])\b/);
    if (m) {
      const num = ((+m[1] + 6) % 12) + 1;
      return fromCamelot(num, m[2].toLowerCase() === 'd' ? 'B' : 'A');
    }
    m = t.match(/^([A-Ga-g])\s*([#♯b♭]?)\s*(m(?!aj)|min(?:or)?|maj(?:or)?|M)?/);
    if (m) {
      const base = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }[m[1].toLowerCase()];
      let pc = base;
      if (m[2] === '#' || m[2] === '♯') pc += 1;
      if (m[2] === 'b' || m[2] === '♭') pc -= 1;
      pc = (pc + 12) % 12;
      const q = m[3] || '';
      const minor = q === 'm' || /^min/i.test(q);
      return { pc, mode: minor ? 'minor' : 'major' };
    }
    return null;
  }

  /**
   * Relación armónica entre dos tonalidades. Devuelve { score 0-1, label, code }.
   */
  function relation(a, b) {
    if (!a || !b || a.pc == null || b.pc == null || a.pc < 0 || b.pc < 0) {
      return { score: 0, label: 'Desconocida', code: 'unknown' };
    }
    const ca = toCamelot(a.pc, a.mode), cb = toCamelot(b.pc, b.mode);
    const d = (cb.num - ca.num + 12) % 12; // distancia en la rueda (sentido horario)
    if (ca.letter === cb.letter) {
      if (d === 0) return { score: 1, label: 'Misma tonalidad', code: 'same' };
      if (d === 1) return { score: 0.9, label: '+1 (sube)', code: 'up1' };
      if (d === 11) return { score: 0.9, label: '−1 (baja)', code: 'down1' };
      if (d === 2) return { score: 0.6, label: 'Energy boost +2', code: 'boost2' };
      if (d === 7) return { score: 0.55, label: '+1 semitono', code: 'semitone' };
      if (d === 10) return { score: 0.4, label: '−2', code: 'down2' };
      return { score: 0, label: 'Choque', code: 'clash' };
    }
    if (d === 0) return { score: 0.9, label: ca.letter === 'A' ? 'Relativa mayor' : 'Relativa menor', code: 'relative' };
    // Mezcla diagonal: nA -> (n+1)B  /  nB -> (n-1)A
    if ((ca.letter === 'A' && d === 1) || (ca.letter === 'B' && d === 11)) {
      return { score: 0.6, label: 'Diagonal', code: 'diagonal' };
    }
    if ((ca.letter === 'A' && d === 3) || (ca.letter === 'B' && d === 9)) {
      return { score: 0.4, label: 'Cambio de modo', code: 'mood' };
    }
    return { score: 0, label: 'Choque', code: 'clash' };
  }

  /** Lista de tonalidades compatibles (para resaltar en la rueda). */
  function compatibleKeys(key) {
    const out = [];
    for (let pc = 0; pc < 12; pc++) {
      for (const mode of ['major', 'minor']) {
        const r = relation(key, { pc, mode });
        if (r.score >= 0.55) out.push({ pc, mode, score: r.score, label: r.label });
      }
    }
    return out;
  }

  /** Compatibilidad de tempo (considera doble y mitad de tempo). */
  function bpmScore(a, b) {
    if (!a || !b) return { score: 0, diff: Infinity };
    let best = Infinity;
    for (const f of [1, 2, 0.5]) {
      const d = Math.abs(b * f - a) / a;
      if (d < best) best = d;
    }
    let score;
    if (best <= 0.02) score = 1;
    else if (best <= 0.04) score = 0.8;
    else if (best <= 0.06) score = 0.55;
    else if (best <= 0.1) score = 0.25;
    else score = 0;
    return { score, diff: best };
  }

  /** Nueva tonalidad y BPM al cambiar el pitch (velocidad) en un porcentaje, sin key-lock. */
  function pitchShift(key, bpm, percent) {
    const semis = 12 * Math.log2(1 + percent / 100);
    const r = Math.round(semis);
    const out = { bpm: bpm ? bpm * (1 + percent / 100) : null, semitones: semis, key: null };
    if (key && key.pc >= 0) out.key = { pc: ((key.pc + r) % 12 + 12) % 12, mode: key.mode };
    return out;
  }

  /** Puntuación de transición entre dos pistas analizadas (0-1). */
  function transitionScore(a, b) {
    const kr = relation(a.key, b.key);
    const br = bpmScore(a.bpm, b.bpm);
    const ed = (a.energy && b.energy) ? Math.abs(a.energy - b.energy) : 3;
    const es = Math.max(0, 1 - ed / 5);
    return { score: 0.55 * kr.score + 0.3 * br.score + 0.15 * es, key: kr, bpm: br, energyDiff: ed };
  }

  const api = {
    MAJOR_NAMES, MINOR_NAMES, toCamelot, fromCamelot, camelotStr, musicalStr, openKeyStr,
    formatKey, parseKey, relation, compatibleKeys, bpmScore, pitchShift, transitionScore
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HKCamelot = api;
})(typeof self !== 'undefined' ? self : this);
