/*
 * HarmoniKey — motor de análisis de audio (tonalidad, BPM, energía, cue points, forma de onda).
 * Autocontenido: la fábrica se serializa para crear Web Workers (funciona también desde file://).
 * Entrada: muestras mono Float32Array a ~22050 Hz.
 */
(function (root) {
  'use strict';

  function HKAnalysisFactory() {
    'use strict';

    // ---------------------------------------------------------------- FFT
    const fftCache = {};
    function getFFT(n) {
      if (fftCache[n]) return fftCache[n];
      const levels = Math.round(Math.log2(n));
      const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
      for (let i = 0; i < n / 2; i++) {
        cos[i] = Math.cos(2 * Math.PI * i / n);
        sin[i] = Math.sin(2 * Math.PI * i / n);
      }
      const rev = new Uint32Array(n);
      for (let i = 0; i < n; i++) {
        let x = i, r = 0;
        for (let b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>>= 1; }
        rev[i] = r;
      }
      function transform(re, im) {
        for (let i = 0; i < n; i++) {
          const j = rev[i];
          if (j > i) {
            let t = re[i]; re[i] = re[j]; re[j] = t;
            t = im[i]; im[i] = im[j]; im[j] = t;
          }
        }
        for (let size = 2; size <= n; size *= 2) {
          const half = size >>> 1, step = n / size;
          for (let i = 0; i < n; i += size) {
            for (let j = i, k = 0; j < i + half; j++, k += step) {
              const l = j + half;
              const tre = re[l] * cos[k] + im[l] * sin[k];
              const tim = -re[l] * sin[k] + im[l] * cos[k];
              re[l] = re[j] - tre; im[l] = im[j] - tim;
              re[j] += tre; im[j] += tim;
            }
          }
        }
      }
      fftCache[n] = transform;
      return transform;
    }

    function hann(n) {
      const w = new Float64Array(n);
      for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
      return w;
    }

    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const dbOf = (p) => 10 * Math.log10(p + 1e-12);

    // ------------------------------------------------------------- Tonalidad
    // Perfiles tonales (mezcla normalizada de Krumhansl-Kessler y Temperley) — índice = intervalo desde la tónica
    const PROF_MAJOR = blend(
      [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
      [5.0, 2.0, 3.5, 2.0, 4.5, 4.0, 2.0, 4.5, 2.0, 3.5, 1.5, 4.0]);
    const PROF_MINOR = blend(
      [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
      [5.0, 2.0, 3.5, 4.5, 2.0, 4.0, 2.0, 4.5, 3.5, 2.0, 1.5, 4.0]);

    function blend(a, b) {
      const sa = a.reduce((s, v) => s + v, 0), sb = b.reduce((s, v) => s + v, 0);
      return a.map((v, i) => v / sa + b[i] / sb);
    }

    function pearson(x, y) {
      const n = x.length;
      let mx = 0, my = 0;
      for (let i = 0; i < n; i++) { mx += x[i]; my += y[i]; }
      mx /= n; my /= n;
      let sxy = 0, sxx = 0, syy = 0;
      for (let i = 0; i < n; i++) {
        const dx = x[i] - mx, dy = y[i] - my;
        sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
      }
      return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
    }

    /** Cromagrama global con picos espectrales interpolados y estimación de afinación (36 bins). */
    function computeChroma(x, sr, progress) {
      const N = 8192, hop = 4096;
      const fft = getFFT(N), win = hann(N);
      const re = new Float64Array(N), im = new Float64Array(N), mag = new Float64Array(N / 2);
      const c36 = new Float64Array(36);
      const kMin = Math.max(2, Math.floor(50 * N / sr)), kMax = Math.min(N / 2 - 2, Math.ceil(2500 * N / sr));
      const frames = Math.max(0, Math.floor((x.length - N) / hop) + 1);
      const frameChroma = new Float64Array(36);
      let used = 0;
      for (let f = 0; f < frames; f++) {
        const off = f * hop;
        let e = 0;
        for (let i = 0; i < N; i++) { const v = x[off + i]; re[i] = v * win[i]; im[i] = 0; e += v * v; }
        if (e / N < 1e-7) continue; // silencio
        fft(re, im);
        let maxMag = 0;
        for (let k = kMin - 1; k <= kMax + 1; k++) {
          const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
          mag[k] = m;
          if (m > maxMag) maxMag = m;
        }
        if (maxMag <= 0) continue;
        frameChroma.fill(0);
        const thr = maxMag * 0.02;
        for (let k = kMin; k <= kMax; k++) {
          const b = mag[k];
          if (b < thr || b <= mag[k - 1] || b < mag[k + 1]) continue;
          const a = mag[k - 1], g = mag[k + 1];
          const den = a - 2 * b + g;
          const p = den !== 0 ? 0.5 * (a - g) / den : 0;
          const freq = (k + p) * sr / N;
          const midi3 = 3 * (69 + 12 * Math.log2(freq / 440));
          const nb = Math.round(midi3);
          const dev = Math.abs(midi3 - nb);
          const w = Math.cos(Math.PI * dev / 1.5); // dev ∈ [0, 0.5] (en tercios de semitono)
          // Ponderación: realza registros graves-medios donde está la armonía
          const fw = freq < 120 ? 0.8 : freq < 1000 ? 1 : 0.6;
          frameChroma[((nb % 36) + 36) % 36] += w * fw * Math.sqrt(b);
        }
        let mx = 0;
        for (let i = 0; i < 36; i++) if (frameChroma[i] > mx) mx = frameChroma[i];
        if (mx > 0) {
          const ew = Math.sqrt(e / N); // las tramas fuertes pesan algo más
          for (let i = 0; i < 36; i++) c36[i] += (frameChroma[i] / mx) * (0.5 + Math.min(1, ew * 10));
          used++;
        }
        if (progress && (f & 63) === 0) progress(f / frames);
      }
      // Afinación: desplazamiento de -1/3, 0 o +1/3 de semitono con más energía
      let bestT = 0, bestS = -1;
      for (let t = -1; t <= 1; t++) {
        let s = 0;
        for (let pc = 0; pc < 12; pc++) s += c36[(3 * pc + t + 36) % 36];
        if (s > bestS) { bestS = s; bestT = t; }
      }
      const chroma = new Float64Array(12);
      for (let pc = 0; pc < 12; pc++) {
        const c = 3 * pc + bestT;
        chroma[pc] = c36[(c + 36) % 36] + 0.5 * (c36[(c - 1 + 36) % 36] + c36[(c + 1) % 36]);
      }
      return { chroma, tuningCents: bestT * 33.3, framesUsed: used };
    }

    function detectKey(chroma) {
      const scores = [];
      for (let tonic = 0; tonic < 12; tonic++) {
        const rot = new Float64Array(12);
        for (let i = 0; i < 12; i++) rot[i] = chroma[(tonic + i) % 12];
        scores.push({ pc: tonic, mode: 'major', score: pearson(rot, PROF_MAJOR) });
        scores.push({ pc: tonic, mode: 'minor', score: pearson(rot, PROF_MINOR) });
      }
      scores.sort((a, b) => b.score - a.score);
      const best = scores[0], second = scores[1];
      const conf = clamp(best.score, 0, 1) * 0.6 + clamp((best.score - second.score) * 4, 0, 1) * 0.4;
      return { pc: best.pc, mode: best.mode, confidence: conf, candidates: scores.slice(0, 4) };
    }

    // ----------------------------------------------------- Onsets y bandas
    function spectralFeatures(x, sr, progress) {
      const N = 1024, hop = 512;
      const fft = getFFT(N), win = hann(N);
      const re = new Float64Array(N), im = new Float64Array(N);
      const half = N / 2;
      let prev = new Float64Array(half), cur = new Float64Array(half);
      const frames = Math.max(1, Math.floor((x.length - N) / hop) + 1);
      const onset = new Float32Array(frames), low = new Float32Array(frames), mid = new Float32Array(frames),
        high = new Float32Array(frames), rms = new Float32Array(frames), peak = new Float32Array(frames),
        lowFlux = new Float32Array(frames);
      const kLow = Math.round(150 * N / sr), kMid = Math.round(2500 * N / sr);
      for (let f = 0; f < frames; f++) {
        const off = f * hop;
        let e = 0, pk = 0;
        for (let i = 0; i < N; i++) {
          const v = x[off + i] || 0;
          re[i] = v * win[i]; im[i] = 0;
          if (i < hop) { e += v * v; const a = v < 0 ? -v : v; if (a > pk) pk = a; }
        }
        rms[f] = Math.sqrt(e / hop);
        peak[f] = pk;
        fft(re, im);
        let flux = 0, lflux = 0, bl = 0, bm = 0, bh = 0;
        for (let k = 1; k < half; k++) {
          const p = re[k] * re[k] + im[k] * im[k];
          const lm = Math.log1p(100 * Math.sqrt(p));
          cur[k] = lm;
          const d = lm - prev[k];
          if (d > 0) { flux += k < kLow ? d * 1.5 : d; if (k < kLow) lflux += d; }
          if (k < kLow) bl += p; else if (k < kMid) bm += p; else bh += p;
        }
        onset[f] = f === 0 ? 0 : flux;
        lowFlux[f] = f === 0 ? 0 : lflux;
        low[f] = bl; mid[f] = bm; high[f] = bh;
        const t = prev; prev = cur; cur = t;
        if (progress && (f & 1023) === 0) progress(f / frames);
      }
      // Detrend: restar media local y rectificar
      const W = 16, det = new Float32Array(frames);
      let acc = 0;
      const q = [];
      for (let f = 0; f < frames; f++) {
        acc += onset[f]; q.push(onset[f]);
        if (q.length > 2 * W + 1) acc -= q.shift();
        const center = f - W;
        if (center >= 0) det[center] = Math.max(0, onset[center] - acc / q.length);
      }
      for (let f = Math.max(0, frames - W); f < frames; f++) det[f] = Math.max(0, onset[f] - acc / q.length);
      return { fps: sr / hop, hop, N, onset: det, lowFlux, low, mid, high, rms, peak, frames };
    }

    function autocorr(sig) {
      let n = 1;
      while (n < sig.length * 2) n <<= 1;
      const re = new Float64Array(n), im = new Float64Array(n);
      let mean = 0;
      for (let i = 0; i < sig.length; i++) mean += sig[i];
      mean /= sig.length || 1;
      for (let i = 0; i < sig.length; i++) re[i] = sig[i] - mean;
      const fft = getFFT(n);
      fft(re, im);
      for (let i = 0; i < n; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0; }
      fft(re, im);
      const out = new Float64Array(sig.length);
      const z = re[0] || 1;
      for (let i = 0; i < sig.length; i++) out[i] = re[i] / z;
      return out;
    }

    function detectTempo(sf) {
      const { onset, fps } = sf;
      const acf = autocorr(onset);
      const at = (lag) => {
        const i = Math.floor(lag);
        if (i + 1 >= acf.length || i < 0) return 0;
        const fr = lag - i;
        return acf[i] * (1 - fr) + acf[i + 1] * fr;
      };
      const coarse = (bpm) => {
        const L = 60 * fps / bpm;
        let s = 0;
        for (let m = 1; m <= 4; m++) s += Math.max(0, at(m * L));
        return s;
      };
      // Puntuación sin sesgo para localizar picos; el prior solo decide entre familias (doble/mitad)
      const raw = [];
      for (let b = 70; b <= 185.0001; b += 0.05) raw.push([b, coarse(b)]);
      let best = 120, bestS = -Infinity;
      for (let i = 1; i < raw.length - 1; i++) {
        if (raw[i][1] < raw[i - 1][1] || raw[i][1] < raw[i + 1][1]) continue;
        const b = raw[i][0];
        const s = raw[i][1] * Math.exp(-0.5 * Math.pow(Math.log2(b / 125) / 0.9, 2));
        if (s > bestS) { bestS = s; best = b; }
      }
      // Refinamiento fino usando múltiplos largos del periodo
      const maxM = Math.max(4, Math.min(32, Math.floor(acf.length / (60 * fps / best)) - 1));
      const fine = (bpm) => {
        const L = 60 * fps / bpm;
        let s = 0;
        for (let m = 1; m <= maxM; m++) s += at(m * L);
        return s;
      };
      let fb = best, fs = -Infinity;
      for (let b = best * 0.985; b <= best * 1.015; b += 0.002) {
        const s = fine(b);
        if (s > fs) { fs = s; fb = b; }
      }
      let bpm = fb;
      if (Math.abs(bpm - Math.round(bpm)) < 0.15) bpm = Math.round(bpm);
      else bpm = Math.round(bpm * 100) / 100;
      const L = 60 * fps / bpm;
      const strength = clamp(at(L), 0, 1);
      const confidence = clamp(strength * 1.6, 0, 1);
      return { bpm, confidence, strength };
    }

    /** Fase del beat (primer beat) y downbeat (primer tiempo de compás). */
    function beatGrid(sf, bpm) {
      const { onset, lowFlux, fps, frames, rms, low } = sf;
      const P = 60 * fps / bpm;
      // Señal de fase: onsets generales + flujo de graves (bombo) con más peso
      let mo = 0, ml = 0;
      for (let f = 0; f < frames; f++) { mo += onset[f]; ml += lowFlux[f]; }
      mo = mo / frames || 1; ml = ml / frames || 1;
      const ph = new Float32Array(frames);
      for (let f = 0; f < frames; f++) ph[f] = onset[f] / mo + 2 * lowFlux[f] / ml;
      const val = (pos) => {
        const i = Math.floor(pos), fr = pos - i;
        if (i < 0 || i + 1 >= frames) return 0;
        return ph[i] * (1 - fr) + ph[i + 1] * fr;
      };
      let bestPhi = 0, bestS = -1;
      for (let phi = 0; phi < P; phi += 0.1) {
        let s = 0;
        for (let pos = phi; pos < frames - 1; pos += P) s += val(pos);
        if (s > bestS) { bestS = s; bestPhi = phi; }
      }
      // Compensación: el flujo en la trama f refleja el cambio centrado aprox. en f*hop + N/2
      const frameToSec = (f) => (f * sf.hop + sf.N / 2) / (sf.hop * fps);
      const beatSec = 60 / bpm;
      let first = frameToSec(bestPhi);
      while (first - beatSec >= -0.03) first -= beatSec; // tolerancia: beat justo en t≈0
      // Downbeat: fase (de 4) donde más cambia la energía grave / global entre compases
      const nBeats = Math.floor(((frames / fps) - first) / beatSec);
      const beatEnergy = new Float64Array(nBeats);
      for (let b = 0; b < nBeats; b++) {
        const f0 = Math.max(0, Math.floor((first + b * beatSec) * fps)), f1 = Math.floor((first + (b + 1) * beatSec) * fps);
        let e = 0, el = 0;
        for (let f = f0; f < f1 && f < frames; f++) { e += rms[f]; el += low[f]; }
        beatEnergy[b] = dbOf(e * e) + 0.5 * dbOf(el);
      }
      // Limitar el rango dinámico para que silencios (inicio/final) no dominen
      let bmax = -Infinity;
      for (let b = 0; b < nBeats; b++) if (beatEnergy[b] > bmax) bmax = beatEnergy[b];
      for (let b = 0; b < nBeats; b++) beatEnergy[b] = Math.max(bmax - 30, beatEnergy[b] || bmax - 30);
      let bestJ = 0, bestJS = -1;
      for (let j = 0; j < 4; j++) {
        let s = 0;
        // los grandes cambios (entradas/salidas de secciones) caen en el tiempo 1 del compás
        for (let b = j + 4; b < nBeats; b += 4) { const d = beatEnergy[b] - beatEnergy[b - 1]; s += d * d; }
        if (s > bestJS) { bestJS = s; bestJ = j; }
      }
      const downbeat = first + bestJ * beatSec;
      return { firstBeat: first, downbeat, beatSec };
    }

    // ---------------------------------------------------------- Energía
    function energyFrom(loudDb, rhythm, bright, bpm, bass) {
      const loud = clamp((loudDb + 26) / 18, 0, 1);
      const br = clamp(bright / 0.12, 0, 1);
      const tempo = clamp((bpm - 70) / 110, 0, 1);
      const bs = clamp(bass, 0, 1);
      const v = 0.4 * loud + 0.2 * clamp(rhythm, 0, 1) + 0.12 * br + 0.15 * tempo + 0.13 * bs;
      return clamp(Math.round(1 + 9 * v), 1, 10);
    }

    function rangeStats(sf, f0, f1) {
      let e = 0, l = 0, m = 0, h = 0, o = 0, n = 0;
      for (let f = Math.max(0, f0); f < Math.min(sf.frames, f1); f++) {
        const r = sf.rms[f];
        e += r * r; l += sf.low[f]; m += sf.mid[f]; h += sf.high[f]; o += sf.onset[f]; n++;
      }
      if (!n) return { loudDb: -90, bright: 0, bassRatio: 0, onset: 0 };
      const tot = l + m + h + 1e-12;
      return { loudDb: dbOf(e / n), bright: h / tot, bassRatio: l / tot, onset: o / n };
    }

    // ------------------------------------------------- Segmentos y cues
    function segmentAndCues(sf, grid, bpm, globalOnset, maxCues) {
      const { fps, frames } = sf;
      const barSec = grid.beatSec * 4;
      const start = grid.downbeat;
      const nBars = Math.floor((frames / fps - start) / barSec);
      if (nBars < 4) {
        return { cues: [{ time: Math.max(0, start), label: 'Inicio', bar: 0 }], segments: [] };
      }
      const feats = [];
      for (let b = 0; b < nBars; b++) {
        const f0 = Math.max(0, Math.floor((start + b * barSec) * fps)), f1 = Math.floor((start + (b + 1) * barSec) * fps);
        const s = rangeStats(sf, f0, f1);
        let lowE = 0, n = 0;
        for (let f = f0; f < f1 && f < frames; f++) { lowE += sf.low[f]; n++; }
        feats.push({ rms: s.loudDb, low: dbOf(lowE / Math.max(1, n)), on: s.onset, st: s });
      }
      const z = (key) => {
        const vals = feats.map((f) => f[key]);
        const m = vals.reduce((a, b) => a + b, 0) / vals.length;
        const sd = Math.sqrt(vals.reduce((a, b) => a + (b - m) * (b - m), 0) / vals.length) || 1;
        return vals.map((v) => (v - m) / sd);
      };
      const zr = z('rms'), zl = z('low'), zo = z('on');
      const meanRange = (arr, a, b) => { let s = 0; for (let i = a; i < b; i++) s += arr[i]; return s / Math.max(1, b - a); };
      const cand = [];
      const W = 4;
      for (let b = W; b <= nBars - W; b += 4) {
        const nov = Math.abs(meanRange(zr, b, b + W) - meanRange(zr, b - W, b)) +
          1.5 * Math.abs(meanRange(zl, b, b + W) - meanRange(zl, b - W, b)) +
          0.7 * Math.abs(meanRange(zo, b, b + W) - meanRange(zo, b - W, b));
        // Bonificación a fronteras de frase (múltiplos de 8 y 16 compases)
        const phrase = b % 16 === 0 ? 1.15 : b % 8 === 0 ? 1.07 : 1;
        cand.push({ bar: b, nov: nov * phrase });
      }
      cand.sort((a, b) => b.nov - a.nov);
      const chosen = [0];
      for (const c of cand) {
        if (chosen.length >= maxCues) break;
        if (c.nov < 0.9) break;
        if (chosen.every((x) => Math.abs(x - c.bar) >= 8)) chosen.push(c.bar);
      }
      chosen.sort((a, b) => a - b);
      // Segmentos y etiquetas
      const segments = [];
      for (let i = 0; i < chosen.length; i++) {
        const b0 = chosen[i], b1 = i + 1 < chosen.length ? chosen[i + 1] : nBars;
        const lowLvl = meanRange(zl, b0, b1), rmsLvl = meanRange(zr, b0, b1);
        const f0 = Math.max(0, Math.floor((start + b0 * barSec) * fps)), f1 = Math.floor((start + b1 * barSec) * fps);
        const st = rangeStats(sf, f0, f1);
        const rhythm = globalOnset > 0 ? 0.5 * st.onset / globalOnset : 0.5;
        segments.push({
          startBar: b0, endBar: b1,
          start: start + b0 * barSec, end: Math.min(frames / fps, start + b1 * barSec),
          level: lowLvl * 0.6 + rmsLvl * 0.4,
          energy: energyFrom(st.loudDb, rhythm, st.bright, bpm, st.bassRatio * 2.5)
        });
      }
      for (let i = 0; i < segments.length; i++) {
        const s = segments[i], prev = segments[i - 1];
        const high = s.level > -0.15;
        let label;
        if (i === 0) label = high ? 'Inicio' : 'Intro';
        else if (i === segments.length - 1 && !high && s.endBar - s.startBar >= 4) label = 'Outro';
        else if (!high) label = 'Breakdown';
        else if (prev && prev.level < s.level - 0.5) label = 'Drop';
        else label = 'Sección';
        s.label = label;
      }
      const cues = segments.map((s, i) => ({ time: Math.max(0, s.start), label: s.label, bar: s.startBar, energy: s.energy, index: i }));
      return { cues, segments };
    }

    // ------------------------------------------------------- Forma de onda
    function waveform(sf, buckets) {
      const { frames } = sf;
      const B = Math.min(buckets, frames);
      const amp = new Float32Array(B), lo = new Float32Array(B), mi = new Float32Array(B), hi = new Float32Array(B);
      for (let b = 0; b < B; b++) {
        const f0 = Math.floor(b * frames / B), f1 = Math.max(f0 + 1, Math.floor((b + 1) * frames / B));
        let pk = 0, l = 0, m = 0, h = 0;
        for (let f = f0; f < f1; f++) {
          if (sf.peak[f] > pk) pk = sf.peak[f];
          l += sf.low[f]; m += sf.mid[f]; h += sf.high[f];
        }
        const sl = Math.sqrt(l), sm = Math.sqrt(m), sh = Math.sqrt(h) * 1.6;
        const t = sl + sm + sh + 1e-12;
        amp[b] = pk; lo[b] = sl / t; mi[b] = sm / t; hi[b] = sh / t;
      }
      let mx = 0;
      for (let b = 0; b < B; b++) if (amp[b] > mx) mx = amp[b];
      if (mx > 0) for (let b = 0; b < B; b++) amp[b] /= mx;
      return { amp, low: lo, mid: mi, high: hi };
    }

    // ------------------------------------------------------------ Principal
    function analyze(x, sr, opts) {
      opts = opts || {};
      const progress = opts.progress || null;
      const duration = x.length / sr;
      const t0 = Date.now();
      const p = (base, span) => progress ? (v) => progress(base + span * v) : null;

      const kc = computeChroma(x, sr, p(0, 0.5));
      const key = kc.framesUsed > 0 ? detectKey(kc.chroma) : { pc: -1, mode: 'major', confidence: 0, candidates: [] };

      const sf = spectralFeatures(x, sr, p(0.5, 0.4));
      const tempo = detectTempo(sf);
      const grid = beatGrid(sf, tempo.bpm);

      const g = rangeStats(sf, 0, sf.frames);
      // Ignorar silencios en la sonoridad global
      let e = 0, n = 0;
      for (let f = 0; f < sf.frames; f++) if (sf.rms[f] > 0.003) { e += sf.rms[f] * sf.rms[f]; n++; }
      const loudDb = n ? dbOf(e / n) : -90;
      const energy = energyFrom(loudDb, tempo.strength * 2, g.bright, tempo.bpm, g.bassRatio * 2.5);

      const seg = segmentAndCues(sf, grid, tempo.bpm, g.onset, opts.maxCues || 8);
      const wf = waveform(sf, opts.waveformBuckets || 1200);
      if (progress) progress(1);

      return {
        version: 1,
        duration,
        key: { pc: key.pc, mode: key.mode },
        keyConfidence: key.confidence,
        keyCandidates: key.candidates.map((c) => ({ pc: c.pc, mode: c.mode, score: c.score })),
        tuningCents: kc.tuningCents,
        bpm: tempo.bpm,
        bpmConfidence: tempo.confidence,
        firstBeat: grid.firstBeat,
        downbeat: grid.downbeat,
        energy,
        loudnessDb: loudDb,
        cues: seg.cues,
        segments: seg.segments.map((s) => ({ start: s.start, end: s.end, label: s.label, energy: s.energy })),
        waveform: wf,
        analysisMs: Date.now() - t0
      };
    }

    return { analyze, computeChroma, detectKey, spectralFeatures, detectTempo, getFFT };
  }

  const api = HKAnalysisFactory();
  api.factorySource = HKAnalysisFactory.toString();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HKAnalysis = api;
})(typeof self !== 'undefined' ? self : this);
