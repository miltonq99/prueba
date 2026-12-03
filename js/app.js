/* HarmoniKey — aplicación principal. */
(function () {
  'use strict';
  const C = window.HKCamelot, ID3 = window.HKID3, Store = window.HKStore, EXP = window.HKExport;
  const $ = (id) => document.getElementById(id);
  const AUDIO_RE = /\.(mp3|wav|wave|aiff|aif|flac|m4a|mp4|aac|ogg|oga|opus|webm|alac)$/i;
  const ROW = 34;
  const CUE_COLORS = ['#ff5c5c', '#ff9f43', '#f7d046', '#4cd97b', '#2ec4b6', '#5b8cff', '#a66bff', '#ff6bb3'];

  // ------------------------------------------------------------------ Estado
  const DEFAULTS = {
    notation: 'camelot', tagKey: true, tagKeyFmt: 'notation', tagBpm: true, tagComment: true,
    commentTpl: '{camelot} - Energy {energy}', tagTitle: false,
    workers: Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)), maxCues: 8
  };
  const settings = Object.assign({}, DEFAULTS, safeJSON(localStorage.getItem('hk.settings')) || {});
  const lib = new Map();          // id -> pista
  let view = [];                  // pistas filtradas y ordenadas
  const selected = new Set();
  let focusId = null, anchorIdx = -1;
  let sort = { col: 'added', dir: 1 };
  let keyFilter = null;           // {pc, mode}
  let mix = safeJSON(localStorage.getItem('hk.mix')) || [];
  let playingId = null;

  function safeJSON(s) { try { return JSON.parse(s); } catch (e) { return null; } }
  const saveSettings = () => localStorage.setItem('hk.settings', JSON.stringify(settings));
  const saveMix = () => { localStorage.setItem('hk.mix', JSON.stringify(mix)); $('mixCount').textContent = mix.length; };

  // ------------------------------------------------------------------ Utilidades
  const fmtTime = (s) => {
    if (!isFinite(s)) return '–';
    s = Math.max(0, s);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = Math.floor(s % 60);
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
  };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtBpm = (b) => b ? (Number.isInteger(b) ? String(b) : b.toFixed(1)) : '';
  let toastTimer = null;
  function toast(msg, ms) {
    const el = $('toast');
    el.innerHTML = msg; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms || 3500);
  }
  function download(name, data, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: type || 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  function keyColor(key) {
    if (!key || key.pc < 0) return '#555';
    const c = C.toCamelot(key.pc, key.mode);
    const h = ((c.num - 1) * 30 + 160) % 360;
    return c.letter === 'A' ? `hsl(${h},68%,64%)` : `hsl(${h},62%,52%)`;
  }
  const energyColor = (e) => `hsl(${Math.round(130 - (e - 1) * 14)},70%,52%)`;
  const keyOf = (t) => t.analysis && t.analysis.key && t.analysis.key.pc >= 0 ? t.analysis.key : null;
  const keyLabel = (k, notation) => k ? C.formatKey(k.pc, k.mode, notation || settings.notation) : '';
  const refreshCues = (t) => { t.cues = t.userCues || (t.analysis && t.analysis.cues) || []; };
  const isMp3 = (t) => /\.mp3$/i.test(t.name);

  function parseName(name) {
    let base = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ');
    base = base.replace(/^\s*\d{1,3}\s*[-.)]\s*/, '');                 // número de pista
    base = base.replace(/^(1[0-2]|[1-9])[AB]\s*-\s*/i, '');             // prefijo Camelot previo
    const parts = base.split(/\s+[-–—]\s+/);
    if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
    return { artist: '', title: base.trim() };
  }

  // ------------------------------------------------------------------ Guardado diferido
  const dirty = new Set();
  let saveTimer = null;
  function markDirty(t) {
    dirty.add(t);
    // throttle (no debounce): en lotes largos se guarda cada segundo, sin esperar al final
    if (!saveTimer) saveTimer = setTimeout(flushSave, 1000);
  }
  async function flushSave() {
    saveTimer = null;
    if (!dirty.size) return;
    const batch = Array.from(dirty);
    dirty.clear();
    try { await Store.putMany(batch); } catch (e) { console.warn('Error guardando', e); }
  }

  // ------------------------------------------------------------------ Render programado
  let renderFlags = { view: false, rows: false, side: false, detail: false };
  let rafPending = false;
  function schedule(what) {
    for (const k of what.split(' ')) renderFlags[k] = true;
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      const f = renderFlags;
      renderFlags = { view: false, rows: false, side: false, detail: false };
      if (f.view) { computeView(); f.rows = true; }
      if (f.rows) renderRows();
      if (f.side) { renderWheel(); renderStats(); }
      if (f.detail) renderDetail();
    });
  }

  // ------------------------------------------------------------------ Importación
  async function addEntries(entries) {
    // entries: [{file, handle?, path?, root?}]
    const added = [];
    let reconnected = 0;
    for (const e of entries) {
      const f = e.file;
      if (!f || !AUDIO_RE.test(f.name)) continue;
      const id = `${f.name}|${f.size}|${f.lastModified}`;
      let t = lib.get(id);
      if (t) {
        t.file = f; if (e.handle) t.handle = e.handle; if (e.root) t.root = e.root;
        if (e.path) t.path = e.path;
        if (t.status === 'missing') t.status = t.analysis ? 'ok' : 'pending';
        reconnected++;
        continue;
      }
      const tags = parseName(f.name);
      t = {
        id, name: f.name, path: e.path || f.webkitRelativePath || f.name, size: f.size, lastModified: f.lastModified,
        file: f, handle: e.handle || null, root: e.root || null, tags, analysis: null, status: 'pending',
        addedAt: Date.now() + added.length / 1000, cues: []
      };
      lib.set(id, t);
      added.push(t);
    }
    if (added.length || reconnected) {
      toast(`${added.length} pista(s) nueva(s)` + (reconnected ? `, ${reconnected} ya estaban en la biblioteca` : ''));
    } else if (entries.length) toast('No se encontraron archivos de audio compatibles.');
    schedule('view side');
    // Leer tags en segundo plano y luego analizar
    readTagsBatch(added).then(() => {
      added.forEach(markDirty);
      schedule('view');
    });
    enqueue(added.concat(Array.from(lib.values()).filter((t) => t.file && !t.analysis && t.status === 'pending' && !added.includes(t))));
  }

  async function readTagsBatch(tracks) {
    let i = 0;
    const worker = async () => {
      while (i < tracks.length) {
        const t = tracks[i++];
        try { await readTags(t); } catch (e) { /* sin tags */ }
        if (i % 50 === 0) schedule('view');
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }

  async function readTags(t) {
    if (!t.file || !isMp3(t)) return;
    const head = await t.file.slice(0, 10).arrayBuffer();
    const size = ID3.tagSize(head);
    let info;
    if (size > 0) info = ID3.read(await t.file.slice(0, Math.min(size, 4 * 1024 * 1024)).arrayBuffer());
    else info = ID3.read(await t.file.slice(Math.max(0, t.file.size - 128)).arrayBuffer());
    if (info.title) t.tags.title = info.title;
    if (info.artist) t.tags.artist = info.artist;
    if (info.album) t.tags.album = info.album;
    if (info.genre) t.tags.genre = info.genre;
    if (info.comment) t.tags.comment = info.comment;
    if (info.key) t.tags.key = info.key;
    if (info.bpm) t.tags.bpm = info.bpm;
  }

  async function* walkDir(dir, prefix) {
    for await (const [name, h] of dir.entries()) {
      if (h.kind === 'file') { if (AUDIO_RE.test(name)) yield { handle: h, path: prefix + name }; }
      else if (!name.startsWith('.')) yield* walkDir(h, prefix + name + '/');
    }
  }

  async function importDirHandle(dir) {
    toast('Leyendo carpeta “' + esc(dir.name) + '”…', 60000);
    const entries = [];
    for await (const e of walkDir(dir, dir.name + '/')) {
      try { entries.push({ file: await e.handle.getFile(), handle: e.handle, path: e.path, root: dir }); } catch (err) { /* ignorar */ }
      if (entries.length % 500 === 0) toast(`Leyendo carpeta… ${entries.length} archivos`, 60000);
    }
    await addEntries(entries);
  }

  async function pickFolder() {
    if (window.showDirectoryPicker) {
      try {
        const dir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'hk-music' });
        await importDirHandle(dir);
      } catch (e) { if (e.name !== 'AbortError') { console.warn(e); $('folderInput').click(); } }
    } else $('folderInput').click();
  }

  async function pickFiles() {
    if (window.showOpenFilePicker) {
      try {
        const hs = await window.showOpenFilePicker({
          multiple: true, id: 'hk-music',
          types: [{ description: 'Audio', accept: { 'audio/*': ['.mp3', '.wav', '.aiff', '.aif', '.flac', '.m4a', '.aac', '.ogg', '.opus'] } }]
        });
        const entries = [];
        for (const h of hs) entries.push({ file: await h.getFile(), handle: h });
        await addEntries(entries);
      } catch (e) { if (e.name !== 'AbortError') $('fileInput').click(); }
    } else $('fileInput').click();
  }

  function readEntryTree(entry, out) {
    return new Promise((resolve) => {
      if (entry.isFile) {
        entry.file((f) => { out.push({ file: f, path: entry.fullPath.replace(/^\//, '') }); resolve(); }, () => resolve());
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const all = [];
        const next = () => reader.readEntries(async (batch) => {
          if (!batch.length) { for (const e of all) await readEntryTree(e, out); resolve(); }
          else { all.push(...batch); next(); }
        }, () => resolve());
        next();
      } else resolve();
    });
  }

  async function handleDrop(dt) {
    const items = Array.from(dt.items || []).filter((i) => i.kind === 'file');
    // Obtener handles (Chromium) de forma síncrona antes de cualquier await
    const handleProms = items.map((i) => (i.getAsFileSystemHandle ? i.getAsFileSystemHandle() : null));
    const entries = items.map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
    const files = Array.from(dt.files || []);
    toast('Leyendo archivos…', 60000);
    if (handleProms.length && handleProms.every(Boolean)) {
      try {
        const hs = await Promise.all(handleProms);
        const out = [];
        for (const h of hs) {
          if (!h) continue;
          if (h.kind === 'directory') { for await (const e of walkDir(h, h.name + '/')) out.push({ file: await e.handle.getFile(), handle: e.handle, path: e.path, root: h }); }
          else out.push({ file: await h.getFile(), handle: h });
        }
        return addEntries(out);
      } catch (e) { console.warn('handles no disponibles', e); }
    }
    if (entries.some(Boolean)) {
      const out = [];
      for (const e of entries) if (e) await readEntryTree(e, out);
      return addEntries(out);
    }
    return addEntries(files.map((f) => ({ file: f })));
  }

  // ------------------------------------------------------------------ Decodificación
  async function decodeMono(file) {
    const buf = await file.arrayBuffer();
    let sr = 22050, audio;
    try {
      const ctx = new OfflineAudioContext(1, 1, sr);
      audio = await ctx.decodeAudioData(buf);
    } catch (e) {
      if (!(e instanceof RangeError || e.name === 'NotSupportedError')) throw e;
      sr = 44100;
      const ctx = new OfflineAudioContext(1, 1, sr);
      audio = await ctx.decodeAudioData(await file.arrayBuffer());
    }
    const n = audio.length, ch = audio.numberOfChannels;
    const out = new Float32Array(n);
    for (let c = 0; c < ch; c++) {
      const d = audio.getChannelData(c);
      for (let i = 0; i < n; i++) out[i] += d[i] / ch;
    }
    if (sr === 44100) { // diezmado simple x2
      const h = new Float32Array(n >> 1);
      for (let i = 0; i < h.length; i++) h[i] = 0.5 * (out[2 * i] + out[2 * i + 1]);
      return { samples: h, sr: 22050 };
    }
    return { samples: out, sr };
  }

  // ------------------------------------------------------------------ Pool de workers
  const pool = {
    workers: [], idle: [], waiting: [], jobs: new Map(), seq: 0, failed: false,
    make() {
      const src = `const HKAnalysis=(${window.HKAnalysis.factorySource})();
self.onmessage=function(e){var d=e.data,last=0;try{var r=HKAnalysis.analyze(d.samples,d.sr,{maxCues:d.maxCues,progress:function(p){var n=Date.now();if(n-last>200){last=n;self.postMessage({id:d.id,progress:p});}}});
var w=r.waveform;self.postMessage({id:d.id,result:r},[w.amp.buffer,w.low.buffer,w.mid.buffer,w.high.buffer]);}catch(err){self.postMessage({id:d.id,error:String(err&&err.message||err)});}};`;
      const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      w.onmessage = (e) => {
        const job = this.jobs.get(e.data.id);
        if (!job) return;
        if (e.data.progress != null) { job.onProgress && job.onProgress(e.data.progress); return; }
        this.jobs.delete(e.data.id);
        this.release(w);
        if (e.data.error) job.reject(new Error(e.data.error)); else job.resolve(e.data.result);
      };
      w.onerror = (e) => { console.warn('Error de worker', e); };
      return w;
    },
    ensure(n) {
      try {
        while (this.workers.length < n) { const w = this.make(); this.workers.push(w); this.idle.push(w); }
      } catch (e) { this.failed = true; console.warn('Workers no disponibles; se analiza en el hilo principal', e); }
    },
    release(w) {
      const next = this.waiting.shift();
      if (next) next(w); else this.idle.push(w);
    },
    acquire() {
      const w = this.idle.shift();
      return w ? Promise.resolve(w) : new Promise((r) => this.waiting.push(r));
    },
    async run(samples, sr, onProgress) {
      this.ensure(settings.workers);
      if (this.failed || !this.workers.length) {
        await new Promise((r) => setTimeout(r, 0));
        return window.HKAnalysis.analyze(samples, sr, { maxCues: settings.maxCues, progress: onProgress });
      }
      const w = await this.acquire();
      const id = ++this.seq;
      return new Promise((resolve, reject) => {
        this.jobs.set(id, { resolve, reject, onProgress });
        w.postMessage({ id, samples, sr, maxCues: settings.maxCues }, [samples.buffer]);
      });
    }
  };

  // ------------------------------------------------------------------ Cola de análisis
  const queue = { items: [], running: 0, paused: false, done: 0, total: 0, errors: 0, t0: 0, cancelled: false };

  function enqueue(tracks) {
    let n = 0;
    for (const t of tracks) {
      if (t.status === 'queued' || t.status === 'running') continue;
      if (!t.file && !t.handle) { t.status = 'missing'; continue; }
      t.status = 'queued'; t.progress = 0;
      queue.items.push(t); n++;
    }
    if (!n) { schedule('view'); return; }
    if (queue.running === 0 && queue.done >= queue.total) { queue.done = 0; queue.total = 0; queue.errors = 0; queue.t0 = performance.now(); }
    queue.total += n;
    queue.cancelled = false;
    updateQueueBar();
    pump();
    schedule('view');
  }

  function pump() {
    while (!queue.paused && queue.running < settings.workers && queue.items.length) {
      const t = queue.items.shift();
      queue.running++;
      processTrack(t).finally(() => {
        queue.running--; queue.done++;
        updateQueueBar();
        schedule('rows side' + (t.id === focusId ? ' detail' : ''));
        if (!queue.items.length && !queue.running) finishQueue();
        else pump();
      });
    }
  }

  async function getFile(t, interactive) {
    if (t.file) return t.file;
    if (t.handle) {
      try {
        let p = await t.handle.queryPermission({ mode: 'read' });
        if (p !== 'granted' && interactive) p = await t.handle.requestPermission({ mode: 'read' });
        if (p === 'granted') { t.file = await t.handle.getFile(); return t.file; }
      } catch (e) { /* sin permiso */ }
    }
    return null;
  }

  async function processTrack(t) {
    t.status = 'running'; t.progress = 0;
    schedule('rows');
    try {
      const file = await getFile(t, false);
      if (!file) { t.status = 'missing'; return; }
      if (file.size > 600 * 1024 * 1024) throw new Error('Archivo demasiado grande');
      const { samples, sr } = await decodeMono(file);
      t.progress = 0.05;
      const r = await pool.run(samples, sr, (p) => { t.progress = 0.05 + 0.95 * p; scheduleProgressRows(); });
      if (queue.cancelled) { t.status = t.analysis ? 'ok' : 'pending'; return; }
      t.analysis = r; t.status = 'ok'; t.error = null; t.userCues = null;
      refreshCues(t);
      markDirty(t);
    } catch (e) {
      console.warn('Error analizando', t.name, e);
      t.status = 'error'; t.error = e.message || String(e); queue.errors++;
      markDirty(t);
    }
  }

  let progTimer = null;
  function scheduleProgressRows() {
    if (progTimer) return;
    progTimer = setTimeout(() => { progTimer = null; schedule('rows'); }, 250);
  }

  function updateQueueBar() {
    const bar = $('queueBar');
    const active = queue.running > 0 || queue.items.length > 0;
    bar.hidden = !active;
    if (!active) return;
    const pct = queue.total ? (queue.done / queue.total) * 100 : 0;
    $('qProgress').style.width = pct.toFixed(1) + '%';
    $('qText').textContent = (queue.paused ? 'En pausa — ' : 'Analizando ') + `${queue.done} / ${queue.total}` + (queue.errors ? ` (${queue.errors} errores)` : '');
    const el = (performance.now() - queue.t0) / 1000;
    if (queue.done > 0 && !queue.paused) {
      const per = el / queue.done;
      $('qEta').textContent = `· ${per.toFixed(1)} s/pista · quedan ~${fmtTime(per * (queue.total - queue.done))}`;
    } else $('qEta').textContent = '';
    $('btnPause').textContent = queue.paused ? 'Reanudar' : 'Pausar';
  }

  function finishQueue() {
    updateQueueBar();
    if (queue.total && !queue.cancelled) {
      const s = ((performance.now() - queue.t0) / 1000);
      toast(`Análisis completado: ${queue.total - queue.errors} pista(s) en ${fmtTime(s)}` + (queue.errors ? ` · ${queue.errors} con error` : ''), 5000);
    }
    schedule('view side detail');
  }

  // ------------------------------------------------------------------ Vista de biblioteca
  function sortValue(t, col) {
    const a = t.analysis;
    switch (col) {
      case 'artist': return (t.tags.artist || '').toLowerCase();
      case 'title': return (t.tags.title || '').toLowerCase();
      case 'key': { const k = keyOf(t); if (!k) return 999; const c = C.toCamelot(k.pc, k.mode); return c.num * 2 + (c.letter === 'B' ? 1 : 0); }
      case 'bpm': return a ? a.bpm : 9999;
      case 'energy': return a ? a.energy : 99;
      case 'duration': return a ? a.duration : 1e9;
      case 'cues': return t.cues ? t.cues.length : 0;
      case 'status': return t.status;
      default: return t.addedAt;
    }
  }

  function computeView() {
    const q = $('search').value.trim().toLowerCase();
    const tokens = q ? q.split(/\s+/) : [];
    const eMin = +$('eMin').value || 1, eMax = +$('eMax').value || 10;
    const bMin = +$('bMin').value || 0, bMax = +$('bMax').value || 0;
    const compat = $('onlyCompat').checked && focusId && lib.get(focusId) && keyOf(lib.get(focusId));
    const ref = compat ? lib.get(focusId) : null;
    const out = [];
    for (const t of lib.values()) {
      const a = t.analysis, k = keyOf(t);
      if (tokens.length) {
        const hay = [t.tags.artist, t.tags.title, t.tags.album, t.tags.genre, t.path,
          k ? C.camelotStr(k.pc, k.mode) : '', k ? C.musicalStr(k.pc, k.mode) : '', k ? C.openKeyStr(k.pc, k.mode) : '',
          a ? String(Math.round(a.bpm)) : ''].join(' ').toLowerCase();
        let ok = true;
        for (const tok of tokens) {
          if (/^(1[0-2]|[1-9])[ab]$/.test(tok) || /^(1[0-2]|[1-9])[dm]$/.test(tok)) {
            if (!k || !hay.split(' ').includes(tok)) { ok = false; break; }
          } else if (!hay.includes(tok)) { ok = false; break; }
        }
        if (!ok) continue;
      }
      if (a && (a.energy < eMin || a.energy > eMax)) continue;
      if ((eMin > 1 || eMax < 10) && !a) continue;
      if (bMin && (!a || a.bpm < bMin)) continue;
      if (bMax && (!a || a.bpm > bMax)) continue;
      if (keyFilter && (!k || k.pc !== keyFilter.pc || k.mode !== keyFilter.mode)) continue;
      if (ref && t !== ref) {
        if (!k || C.relation(keyOf(ref), k).score < 0.55) continue;
      }
      out.push(t);
    }
    const col = sort.col, dir = sort.dir;
    out.sort((x, y) => {
      const a = sortValue(x, col), b = sortValue(y, col);
      if (a < b) return -dir;
      if (a > b) return dir;
      return x.addedAt - y.addedAt;
    });
    view = out;
    document.querySelectorAll('#thead > div').forEach((d) => {
      d.classList.toggle('sorted', d.dataset.sort === col);
      d.dataset.arrow = '';
      const base = d.textContent.replace(/ [▲▼]$/, '');
      d.textContent = d.dataset.sort === col ? base + (dir > 0 ? ' ▲' : ' ▼') : base;
    });
    $('emptyState').hidden = lib.size > 0;
    const analyzed = view.filter((t) => t.analysis).length;
    $('tfoot').textContent = `${view.length} de ${lib.size} pistas · ${analyzed} analizadas · ${selected.size} seleccionadas`;
  }

  function statusHtml(t) {
    switch (t.status) {
      case 'ok': return `<span class="st-ok">✓ Analizada${t.tagsWritten ? ' · tags' : ''}</span>`;
      case 'queued': return '<span class="st-wait">En cola</span>';
      case 'running': return `<span class="st-run">Analizando ${Math.round((t.progress || 0) * 100)}%</span>`;
      case 'error': return `<span class="st-err" title="${esc(t.error)}">Error</span>`;
      case 'missing': return '<span class="st-wait" title="Vuelve a añadir el archivo o la carpeta">Sin archivo</span>';
      default: return '<span class="st-wait">Pendiente</span>';
    }
  }

  function energyHtml(e) {
    if (!e) return '';
    let s = `<span class="ebar" style="--e-color:${energyColor(e)}">`;
    for (let i = 1; i <= 10; i++) s += `<i class="${i <= e ? 'on' : ''}"></i>`;
    return s + `<b>${e}</b></span>`;
  }

  function keyBadge(k, conf) {
    if (!k) return '';
    return `<span class="keyb${conf != null && conf < 0.45 ? ' lowconf' : ''}" style="background:${keyColor(k)}" title="${C.camelotStr(k.pc, k.mode)} · ${C.musicalStr(k.pc, k.mode)}${conf != null ? ' · confianza ' + Math.round(conf * 100) + '%' : ''}">${esc(keyLabel(k))}</span>`;
  }

  function renderRows() {
    const body = $('tbody');
    const n = view.length;
    $('spacer').style.height = n * ROW + 'px';
    const st = body.scrollTop, h = body.clientHeight || 600;
    const first = Math.max(0, Math.floor(st / ROW) - 6), last = Math.min(n, Math.ceil((st + h) / ROW) + 6);
    const focus = focusId && lib.get(focusId), fk = focus && keyOf(focus);
    let html = '';
    for (let i = first; i < last; i++) {
      const t = view[i], a = t.analysis, k = keyOf(t);
      const cls = ['row'];
      if (selected.has(t.id)) cls.push('sel');
      if (t.id === playingId) cls.push('playing');
      if (fk && k && t !== focus && C.relation(fk, k).score >= 0.55) cls.push('compat-hi');
      html += `<div class="${cls.join(' ')}" data-i="${i}" style="top:${i * ROW}px">` +
        `<div class="c-play"><button data-play="${i}" title="Reproducir">${t.id === playingId && !$('audio').paused ? '❚❚' : '▶'}</button></div>` +
        `<div title="${esc(t.path)}">${esc(t.tags.artist)}</div>` +
        `<div class="c-title" title="${esc(t.path)}">${esc(t.tags.title)}</div>` +
        `<div>${keyBadge(k, a && a.keyConfidence)}</div>` +
        `<div>${a ? fmtBpm(a.bpm) : ''}</div>` +
        `<div>${a ? energyHtml(a.energy) : ''}</div>` +
        `<div>${a ? fmtTime(a.duration) : ''}</div>` +
        `<div>${t.cues && t.cues.length ? t.cues.length : ''}</div>` +
        `<div>${statusHtml(t)}</div></div>`;
    }
    $('rows').innerHTML = html;
  }

  function selectIndex(i, e) {
    const t = view[i];
    if (!t) return;
    if (e && e.shiftKey && anchorIdx >= 0) {
      if (!(e.ctrlKey || e.metaKey)) selected.clear();
      const [a, b] = anchorIdx < i ? [anchorIdx, i] : [i, anchorIdx];
      for (let j = a; j <= b; j++) selected.add(view[j].id);
    } else if (e && (e.ctrlKey || e.metaKey)) {
      if (selected.has(t.id)) selected.delete(t.id); else selected.add(t.id);
      anchorIdx = i;
    } else {
      selected.clear(); selected.add(t.id); anchorIdx = i;
    }
    focusId = t.id;
    const tf = $('tfoot');
    tf.textContent = tf.textContent.replace(/\d+ seleccionadas/, selected.size + ' seleccionadas');
    schedule(($('onlyCompat').checked ? 'view ' : '') + 'rows side detail');
  }

  function scrollToIndex(i) {
    const body = $('tbody');
    const top = i * ROW;
    if (top < body.scrollTop) body.scrollTop = top;
    else if (top + ROW > body.scrollTop + body.clientHeight) body.scrollTop = top + ROW - body.clientHeight;
  }

  function focusTrack(id) {
    let i = view.findIndex((t) => t.id === id);
    if (i < 0) {
      // quitar filtros para mostrarla
      keyFilter = null; $('search').value = ''; $('onlyCompat').checked = false; updateKeyChip();
      computeView();
      i = view.findIndex((t) => t.id === id);
    }
    if (i >= 0) { selectIndex(i); scrollToIndex(i); }
  }

  // ------------------------------------------------------------------ Rueda Camelot
  function renderWheel() {
    const svg = $('wheel');
    const counts = {};
    for (const t of lib.values()) { const k = keyOf(t); if (k) { const s = C.camelotStr(k.pc, k.mode); counts[s] = (counts[s] || 0) + 1; } }
    const focus = focusId && lib.get(focusId), fk = focus && keyOf(focus);
    const compat = fk ? C.compatibleKeys(fk) : null;
    const arc = (r0, r1, a0, a1) => {
      const p = (r, a) => [r * Math.cos(a), r * Math.sin(a)];
      const [x0, y0] = p(r1, a0), [x1, y1] = p(r1, a1), [x2, y2] = p(r0, a1), [x3, y3] = p(r0, a0);
      return `M${x0},${y0} A${r1},${r1} 0 0 1 ${x1},${y1} L${x2},${y2} A${r0},${r0} 0 0 0 ${x3},${y3} Z`;
    };
    let html = '';
    for (let n = 1; n <= 12; n++) {
      const mid = ((n - 12) * 30 - 90) * Math.PI / 180, a0 = mid - Math.PI / 12, a1 = mid + Math.PI / 12;
      for (const letter of ['B', 'A']) {
        const key = C.fromCamelot(n, letter);
        const [r0, r1] = letter === 'B' ? [106, 155] : [56, 104];
        const s = n + letter;
        const cls = ['seg'];
        if (fk && C.camelotStr(fk.pc, fk.mode) === s) cls.push('cur');
        else if (compat && !compat.some((c) => c.pc === key.pc && c.mode === key.mode)) cls.push('dim');
        if (keyFilter && keyFilter.pc === key.pc && keyFilter.mode === key.mode) cls.push('filter');
        const rm = (r0 + r1) / 2;
        const tx = rm * Math.cos(mid), ty = rm * Math.sin(mid);
        html += `<path class="${cls.join(' ')}" d="${arc(r0, r1, a0, a1)}" fill="${keyColor(key)}" data-key="${s}"><title>${s} · ${C.musicalStr(key.pc, key.mode)} — ${counts[s] || 0} pista(s)</title></path>`;
        html += `<text x="${tx}" y="${ty - 5}">${esc(C.formatKey(key.pc, key.mode, settings.notation === 'both' ? 'camelot' : settings.notation))}</text>`;
        html += `<text class="cnt" x="${tx}" y="${ty + 8}">${counts[s] ? counts[s] : ''}</text>`;
      }
    }
    if (fk) {
      html += `<text x="0" y="-8" style="fill:#e7e9ee;font-size:20px">${esc(keyLabel(fk, 'camelot'))}</text>` +
        `<text x="0" y="14" style="fill:#8b92a5;font-size:12px">${esc(C.musicalStr(fk.pc, fk.mode))}</text>`;
    } else html += `<text x="0" y="0" style="fill:#8b92a5;font-size:11px">${lib.size} pistas</text>`;
    svg.innerHTML = html;
  }

  function updateKeyChip() {
    const chip = $('keyFilterChip');
    chip.hidden = !keyFilter;
    $('btnClearKey').hidden = !keyFilter;
    if (keyFilter) chip.textContent = 'Tonalidad: ' + C.formatKey(keyFilter.pc, keyFilter.mode, 'both') + ' ✕';
  }

  function renderStats() {
    let total = 0, ok = 0, pend = 0, err = 0, bpmSum = 0, dur = 0;
    const eh = new Array(11).fill(0);
    for (const t of lib.values()) {
      total++;
      if (t.analysis) { ok++; bpmSum += t.analysis.bpm; dur += t.analysis.duration; eh[t.analysis.energy]++; }
      else if (t.status === 'error') err++; else pend++;
    }
    const mx = Math.max(1, ...eh);
    let bars = '';
    for (let e = 1; e <= 10; e++) bars += `<div title="Energía ${e}: ${eh[e]}" style="height:${(eh[e] / mx) * 100}%;background:${energyColor(e)}"></div>`;
    $('stats').innerHTML = `<span>Pistas</span><b>${total}</b><span>Analizadas</span><b>${ok}</b><span>Pendientes</span><b>${pend}</b>` +
      (err ? `<span>Con error</span><b class="st-err">${err}</b>` : '') +
      `<span>BPM medio</span><b>${ok ? (bpmSum / ok).toFixed(1) : '–'}</b><span>Duración total</span><b>${fmtTime(dur)}</b>` +
      `<div class="bars">${bars}</div><span class="muted small">Distribución de energía 1 → 10</span>`;
  }

  // ------------------------------------------------------------------ Detalle y reproductor
  const audio = $('audio');
  let audioUrl = null;

  async function loadAudio(t, autoplay) {
    const f = await getFile(t, true);
    if (!f) { toast('El archivo no está disponible. Vuelve a añadirlo (o su carpeta) para reproducirlo.'); return false; }
    if (playingId !== t.id) {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      audioUrl = URL.createObjectURL(f);
      audio.src = audioUrl;
      playingId = t.id;
      applyPitch();
    }
    if (autoplay) { try { await audio.play(); } catch (e) { toast('No se puede reproducir este formato en tu navegador.'); } }
    schedule('rows detail');
    return true;
  }

  function togglePlay(t) {
    t = t || (focusId && lib.get(focusId));
    if (!t) return;
    if (playingId === t.id && !audio.paused) { audio.pause(); return; }
    if (playingId === t.id) { audio.play(); return; }
    loadAudio(t, true);
  }

  function applyPitch() {
    const p = +$('pitch').value;
    audio.preservesPitch = false; audio.mozPreservesPitch = false; audio.webkitPreservesPitch = false;
    audio.playbackRate = 1 + p / 100;
    $('pitchVal').textContent = (p > 0 ? '+' : '') + p.toFixed(1) + '%';
    const t = focusId && lib.get(focusId);
    if (t && t.analysis) {
      const r = C.pitchShift(keyOf(t), t.analysis.bpm, p);
      $('pitchInfo').textContent = p ? `→ ${r.bpm.toFixed(1)} BPM · ${keyLabel(r.key)} (${r.semitones >= 0 ? '+' : ''}${r.semitones.toFixed(2)} st)` : 'Sin key-lock: el pitch cambia la tonalidad';
    } else $('pitchInfo').textContent = '';
  }

  function renderDetail() {
    const t = focusId && lib.get(focusId);
    $('detailEmpty').hidden = !!t;
    $('detailBody').hidden = !t;
    if (!t) return;
    const a = t.analysis, k = keyOf(t);
    $('dTitle').textContent = t.tags.title || t.name;
    $('dArtist').textContent = [t.tags.artist, t.tags.album].filter(Boolean).join(' — ');
    $('dMeta').innerHTML = a
      ? `${keyBadge(k, a.keyConfidence).replace('class="keyb', 'class="keyb big')} <span class="big">${fmtBpm(a.bpm)}</span><span class="muted">BPM</span> ${energyHtml(a.energy)}`
      : statusHtml(t);
    $('btnPlay').textContent = playingId === t.id && !audio.paused ? '❚❚' : '▶';
    applyPitch();
    drawWave();
    renderCueButtons(t);
    if (a) {
      const cands = (a.keyCandidates || []).slice(1, 4).map((c) => `${C.camelotStr(c.pc, c.mode)} (${C.musicalStr(c.pc, c.mode)})`).join(', ');
      const tagInfo = [t.tags.key ? 'Key: ' + esc(t.tags.key) : '', t.tags.bpm ? 'BPM: ' + t.tags.bpm : '', t.tags.comment ? 'Coment.: ' + esc(t.tags.comment) : ''].filter(Boolean).join(' · ');
      $('dAnalysis').innerHTML = `<div class="kv">
        <span class="muted">Tonalidad</span><span>${C.camelotStr(k.pc, k.mode)} · ${C.musicalStr(k.pc, k.mode)} · ${C.openKeyStr(k.pc, k.mode)}</span>
        <span class="muted">Confianza</span><span>${Math.round(a.keyConfidence * 100)}%</span>
        <span class="muted">Alternativas</span><span>${cands}</span>
        <span class="muted">BPM</span><span>${a.bpm} <span class="muted">(${Math.round(a.bpmConfidence * 100)}%)</span></span>
        <span class="muted">Energía</span><span>${a.energy} / 10</span>
        <span class="muted">Sonoridad</span><span>${a.loudnessDb.toFixed(1)} dBFS RMS</span>
        <span class="muted">Primer compás</span><span>${Math.max(0, a.downbeat).toFixed(3)} s</span>
        ${tagInfo ? `<span class="muted">Tags actuales</span><span>${tagInfo}</span>` : ''}
      </div>`;
    } else $('dAnalysis').innerHTML = `<p class="muted">${t.status === 'error' ? 'Error: ' + esc(t.error) : 'Aún no analizada.'}</p>`;
    renderSuggestions(t);
  }

  function renderCueButtons(t) {
    const cues = t.cues || [];
    $('cueButtons').innerHTML = cues.map((c, i) =>
      `<span class="cue" data-cue="${i}" style="background:${CUE_COLORS[i % 8]}" title="${fmtTime(c.time)}${c.energy ? ' · energía ' + c.energy : ''} (tecla ${i + 1})">${i + 1}. ${esc(c.label)}<span class="x" data-delcue="${i}" title="Eliminar">✕</span></span>`).join('');
    $('btnAddCue').disabled = !t.analysis || cues.length >= 8;
  }

  function jumpCue(i) {
    const t = focusId && lib.get(focusId);
    if (!t || !t.cues || !t.cues[i]) return;
    const go = () => { audio.currentTime = t.cues[i].time; if (audio.paused) audio.play(); };
    if (playingId !== t.id) loadAudio(t, false).then((ok) => { if (ok) { if (audio.readyState >= 1) go(); else audio.addEventListener('loadedmetadata', go, { once: true }); } });
    else go();
  }

  function drawWave() {
    const cv = $('wave');
    const t = focusId && lib.get(focusId);
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W) return;
    if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!t || !t.analysis) {
      g.fillStyle = '#8b92a5'; g.font = '12px system-ui';
      g.fillText(t && t.status === 'running' ? 'Analizando…' : 'Sin análisis', 12, H / 2);
      $('dTime').textContent = '';
      return;
    }
    const a = t.analysis, wf = a.waveform, B = wf.amp.length, dur = a.duration;
    const pos = playingId === t.id ? audio.currentTime : 0;
    const mid = (H - 10) / 2;
    // Rejilla de compases (cada 4 u 8 compases según el zoom)
    if (a.bpm) {
      const bar = 240 / a.bpm;
      const step = (W / dur) * bar * 4 < 12 ? 8 : 4;
      g.fillStyle = '#ffffff10';
      for (let tt = a.downbeat, n = 0; tt < dur; tt += bar, n++) {
        if (tt < 0 || n % step) continue;
        g.fillRect(Math.round((tt / dur) * W), 0, 1, H - 10);
      }
    }
    for (let x = 0; x < W; x++) {
      const b0 = Math.floor((x / W) * B), b1 = Math.max(b0 + 1, Math.floor(((x + 1) / W) * B));
      let amp = 0, lo = 0, mi = 0, hi = 0;
      for (let b = b0; b < b1 && b < B; b++) { if (wf.amp[b] > amp) amp = wf.amp[b]; lo += wf.low[b]; mi += wf.mid[b]; hi += wf.high[b]; }
      const n = b1 - b0; lo /= n; mi /= n; hi /= n;
      const m = Math.max(lo, mi, hi, 1e-6);
      const played = (x / W) * dur <= pos;
      const al = played ? 1 : 0.55;
      g.fillStyle = `rgba(${Math.round(60 + 195 * lo / m)},${Math.round(70 + 150 * mi / m)},${Math.round(90 + 165 * hi / m)},${al})`;
      const h = amp * mid;
      g.fillRect(x, mid - h, 1, h * 2 || 1);
    }
    // Segmentos con energía
    for (const s of a.segments || []) {
      const x0 = (s.start / dur) * W, x1 = (s.end / dur) * W;
      g.fillStyle = energyColor(s.energy);
      g.globalAlpha = 0.8;
      g.fillRect(x0, H - 7, Math.max(1, x1 - x0 - 1), 6);
      g.globalAlpha = 1;
    }
    // Cues
    (t.cues || []).forEach((c, i) => {
      const x = Math.round((c.time / dur) * W);
      g.fillStyle = CUE_COLORS[i % 8];
      g.fillRect(x, 0, 2, H - 10);
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 14, 0); g.lineTo(x + 14, 12); g.lineTo(x, 16); g.fill();
      g.fillStyle = '#0b0d12'; g.font = 'bold 10px system-ui'; g.fillText(String(i + 1), x + 4, 10);
    });
    // Cabezal
    if (playingId === t.id) {
      g.fillStyle = '#fff';
      g.fillRect(Math.round((pos / dur) * W), 0, 2, H - 10);
    }
    $('dTime').textContent = `${fmtTime(pos)} / ${fmtTime(dur)}`;
  }

  function renderSuggestions(t) {
    const box = $('suggestions');
    if (!t.analysis) { box.innerHTML = '<p class="muted">Analiza la pista para ver sugerencias.</p>'; return; }
    const res = [];
    for (const o of lib.values()) {
      if (o === t || !o.analysis) continue;
      const s = C.transitionScore(t.analysis, o.analysis);
      if (s.key.score < 0.4 || s.bpm.score <= 0) continue;
      res.push({ o, s });
    }
    res.sort((x, y) => y.s.score - x.s.score);
    if (!res.length) { box.innerHTML = '<p class="muted">No hay pistas compatibles en la biblioteca (tonalidad + BPM).</p>'; return; }
    box.innerHTML = res.slice(0, 60).map(({ o, s }) => {
      const de = o.analysis.energy - t.analysis.energy;
      return `<div class="sug" data-id="${esc(o.id)}" title="Puntuación ${Math.round(s.score * 100)}%">
        ${keyBadge(keyOf(o))}
        <div class="t">${esc(o.tags.artist ? o.tags.artist + ' – ' : '')}${esc(o.tags.title)}<div class="rel">${esc(s.key.label)} · ${s.bpm.diff < 0.005 ? 'mismo BPM' : (s.bpm.diff * 100).toFixed(1) + '% BPM'}</div></div>
        <span>${fmtBpm(o.analysis.bpm)}</span>
        <span style="color:${energyColor(o.analysis.energy)}">E${o.analysis.energy}${de ? (de > 0 ? ' ↑' : ' ↓') : ''}</span>
        <button data-addmix="${esc(o.id)}" title="Añadir al Mix Builder">+</button></div>`;
    }).join('');
  }

  // ------------------------------------------------------------------ Mix Builder
  function mixTracks() { return mix.map((id) => lib.get(id)).filter(Boolean); }

  function addToMix(ids) {
    let n = 0;
    for (const id of ids) if (!mix.includes(id) && lib.has(id)) { mix.push(id); n++; }
    saveMix();
    renderMix();
    toast(n ? `${n} pista(s) añadida(s) al Mix Builder` : 'Ya estaban en el mix');
  }

  function transClass(s) { return s.score >= 0.75 ? 'good' : s.score >= 0.5 ? 'ok' : 'bad'; }

  function renderMix() {
    mix = mix.filter((id) => lib.has(id));
    $('mixCount').textContent = mix.length;
    const tracks = mixTracks();
    $('mixEmpty').hidden = tracks.length > 0;
    let html = '', total = 0, pairs = 0, clashes = 0, dur = 0;
    tracks.forEach((t, i) => {
      const a = t.analysis;
      if (a) dur += a.duration;
      if (i > 0) {
        const p = tracks[i - 1];
        if (p.analysis && a) {
          const s = C.transitionScore(p.analysis, a);
          total += s.score; pairs++;
          if (s.key.score === 0) clashes++;
          const de = a.energy - p.analysis.energy;
          html += `<li class="trans ${transClass(s)}">${esc(s.key.label)} · ${s.bpm.diff < 0.005 ? 'mismo BPM' : 'Δ BPM ' + (s.bpm.diff * 100).toFixed(1) + '%'} · energía ${de > 0 ? '+' : ''}${de} · ${Math.round(s.score * 100)}%</li>`;
        } else html += '<li class="trans">—</li>';
      }
      html += `<li class="mix-item" draggable="true" data-idx="${i}">
        <span class="n">${i + 1}</span>${keyBadge(keyOf(t))}
        <span class="t">${esc(t.tags.artist ? t.tags.artist + ' – ' : '')}${esc(t.tags.title)}</span>
        <span>${a ? fmtBpm(a.bpm) + ' BPM' : ''}</span>
        <span>${a ? energyHtml(a.energy) : ''}</span>
        <span class="acts"><button data-mplay="${i}" title="Reproducir">▶</button><button data-mup="${i}" title="Subir">↑</button><button data-mdown="${i}" title="Bajar">↓</button><button data-mdel="${i}" title="Quitar">✕</button></span>
      </li>`;
    });
    $('mixList').innerHTML = html;
    $('mixScore').textContent = tracks.length
      ? `${tracks.length} pistas · ${fmtTime(dur)} · compatibilidad media ${pairs ? Math.round((total / pairs) * 100) : 100}% · ${clashes} choque(s) de tonalidad`
      : '';
    drawMixChart(tracks);
  }

  function drawMixChart(tracks) {
    const cv = $('mixChart');
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W) return;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#8b92a5'; g.font = '11px system-ui';
    g.fillText('Energía', 8, 14);
    const pts = tracks.filter((t) => t.analysis);
    if (!pts.length) return;
    const padL = 30, padR = 20, padT = 22, padB = 24;
    const x = (i) => padL + (pts.length === 1 ? (W - padL - padR) / 2 : (i / (pts.length - 1)) * (W - padL - padR));
    const y = (e) => padT + (1 - (e - 1) / 9) * (H - padT - padB);
    g.strokeStyle = '#2a2f3d'; g.lineWidth = 1;
    for (const e of [1, 5, 10]) { g.beginPath(); g.moveTo(padL, y(e)); g.lineTo(W - padR, y(e)); g.stroke(); g.fillText(String(e), 10, y(e) + 4); }
    g.strokeStyle = '#6c8cff'; g.lineWidth = 2; g.beginPath();
    pts.forEach((t, i) => { const px = x(i), py = y(t.analysis.energy); i ? g.lineTo(px, py) : g.moveTo(px, py); });
    g.stroke();
    pts.forEach((t, i) => {
      g.fillStyle = keyColor(keyOf(t));
      g.beginPath(); g.arc(x(i), y(t.analysis.energy), 6, 0, Math.PI * 2); g.fill();
      if (pts.length <= 40) { g.fillStyle = '#8b92a5'; g.textAlign = 'center'; g.fillText(C.camelotStr(keyOf(t).pc, keyOf(t).mode), x(i), H - 8); g.textAlign = 'left'; }
    });
  }

  /** Ordena las pistas para la mejor transición armónica (greedy + recolocación local). */
  function orderMix(mode) {
    const all = mixTracks();
    const tr = all.filter((t) => t.analysis), rest = all.filter((t) => !t.analysis);
    const n = tr.length;
    if (n < 3) { toast('Añade al menos 3 pistas analizadas.'); return; }
    const cost = (a, b, i) => {
      const s = C.transitionScore(a.analysis, b.analysis);
      let c = 1 - s.score;
      const de = b.analysis.energy - a.analysis.energy;
      if (mode === 'up') c += de < 0 ? 0.12 * -de : de > 2 ? 0.05 * (de - 2) : 0;
      if (mode === 'wave') {
        const phase = Math.sin(((i + 1) / n) * Math.PI * 2);  // sube en la primera mitad de cada ciclo
        c += phase > 0 ? (de < 0 ? 0.08 * -de : 0) : (de > 0 ? 0.08 * de : 0);
      }
      return c;
    };
    const total = (ord) => { let s = 0; for (let i = 1; i < ord.length; i++) s += cost(ord[i - 1], ord[i], i - 1); return s; };
    // Inicio: menor energía (ascendente/ola) o la primera actual
    let startIdx = 0;
    if (mode !== 'free') tr.forEach((t, i) => { if (t.analysis.energy < tr[startIdx].analysis.energy) startIdx = i; });
    const used = new Array(n).fill(false);
    let ord = [tr[startIdx]]; used[startIdx] = true;
    for (let k = 1; k < n; k++) {
      const last = ord[ord.length - 1];
      let best = -1, bc = Infinity;
      for (let j = 0; j < n; j++) if (!used[j]) { const c = cost(last, tr[j], k - 1); if (c < bc) { bc = c; best = j; } }
      used[best] = true; ord.push(tr[best]);
    }
    // Mejora local: mover una pista a otra posición si reduce el coste total
    let cur = total(ord), improved = true, passes = 0;
    const budget = Date.now() + 1500;
    while (improved && passes < 40 && Date.now() < budget) {
      improved = false; passes++;
      for (let i = 1; i < n && Date.now() < budget; i++) {
        for (let j = 1; j < n; j++) {
          if (i === j) continue;
          const cand = ord.slice();
          const [x] = cand.splice(i, 1);
          cand.splice(j, 0, x);
          const c = total(cand);
          if (c < cur - 1e-9) { ord = cand; cur = c; improved = true; }
        }
      }
    }
    mix = ord.concat(rest).map((t) => t.id);
    saveMix();
    renderMix();
    toast('Mix ordenado armónicamente.');
  }

  // ------------------------------------------------------------------ Escritura de tags
  function tagFieldsFor(t) {
    const a = t.analysis, k = keyOf(t);
    const vars = {
      key: keyLabel(k), camelot: C.camelotStr(k.pc, k.mode), musical: C.musicalStr(k.pc, k.mode),
      openkey: C.openKeyStr(k.pc, k.mode), bpm: fmtBpm(a.bpm), energy: String(a.energy),
      comment: (t.tags.origComment != null ? t.tags.origComment : t.tags.comment) || ''
    };
    const fill = (tpl) => tpl.replace(/\{(\w+)\}/g, (m, v) => (v in vars ? vars[v] : m)).trim();
    const f = {};
    if (settings.tagKey) {
      f.key = settings.tagKeyFmt === 'musical' ? vars.musical : settings.tagKeyFmt === 'camelot' ? vars.camelot : vars.key;
    }
    if (settings.tagBpm) f.bpm = Number.isInteger(a.bpm) ? a.bpm : Math.round(a.bpm * 10) / 10;
    if (settings.tagComment) f.comment = fill(settings.commentTpl || DEFAULTS.commentTpl);
    if (settings.tagTitle) {
      const base = (t.tags.title || parseName(t.name).title).replace(/^((1[0-2]|[1-9])[ABdm]|[A-G][#b]?m?)\s+-\s+/, '');
      f.title = vars.key + ' - ' + base;
    }
    return f;
  }

  async function writeTags() {
    let tracks = selected.size ? Array.from(selected).map((id) => lib.get(id)) : view.slice();
    tracks = tracks.filter((t) => t && t.analysis && keyOf(t));
    const mp3 = tracks.filter(isMp3);
    const skipped = tracks.length - mp3.length;
    if (!mp3.length) { toast(skipped ? 'La escritura de tags solo admite MP3 (ID3v2) por ahora.' : 'No hay pistas analizadas para escribir.'); return; }
    if (!settings.tagKey && !settings.tagBpm && !settings.tagComment && !settings.tagTitle) { toast('Activa algún campo en Ajustes → Escritura de tags.'); return; }
    // Permisos de escritura: una petición por carpeta raíz
    const roots = new Set(mp3.map((t) => t.root).filter(Boolean));
    for (const r of roots) { try { await r.requestPermission({ mode: 'readwrite' }); } catch (e) { /* */ } }
    const writable = new Set();
    for (const t of mp3) {
      if (!t.handle || !t.handle.createWritable) continue;
      try {
        let p = await t.handle.queryPermission({ mode: 'readwrite' });
        if (p !== 'granted' && !t.root) p = await t.handle.requestPermission({ mode: 'readwrite' });
        if (p === 'granted') writable.add(t);
      } catch (e) { /* */ }
    }
    const others = mp3.filter((t) => !writable.has(t));
    let outDir = null;
    if (others.length) {
      if (window.showDirectoryPicker) {
        if (!confirm(`${others.length} archivo(s) no se pueden modificar directamente (se añadieron sin acceso a su carpeta).\n\nElige una carpeta donde guardar copias con los tags actualizados.`)) return;
        try { outDir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'hk-out' }); } catch (e) { return; }
      } else if (others.length > 15 && !confirm(`Tu navegador no permite escribir en tus archivos: se descargarán ${others.length} copias con los tags actualizados. ¿Continuar?`)) return;
    }
    if (writable.size && !confirm(`Se escribirán los tags (tonalidad/BPM/energía) directamente en ${writable.size} archivo(s) MP3. ¿Continuar?`)) return;
    let done = 0, fail = 0;
    for (const t of mp3) {
      try {
        const file = await getFile(t, true);
        if (!file) throw new Error('sin archivo');
        if (t.tags.origComment == null) t.tags.origComment = t.tags.comment || '';
        const fields = tagFieldsFor(t);
        const out = ID3.write(await file.arrayBuffer(), fields);
        if (writable.has(t)) {
          const w = await t.handle.createWritable();
          await w.write(out); await w.close();
          const nf = await t.handle.getFile();
          rekey(t, nf);
        } else if (outDir) {
          const fh = await outDir.getFileHandle(t.name, { create: true });
          const w = await fh.createWritable(); await w.write(out); await w.close();
        } else download(t.name, new Blob([out], { type: 'audio/mpeg' }));
        if (fields.key) t.tags.key = fields.key;
        if (fields.bpm) t.tags.bpm = fields.bpm;
        if (fields.comment != null) t.tags.comment = fields.comment;
        if (fields.title) t.tags.title = fields.title;
        t.tagsWritten = Date.now();
        markDirty(t);
      } catch (e) { console.warn('Error escribiendo', t.name, e); fail++; }
      done++;
      if (done % 5 === 0 || done === mp3.length) toast(`Escribiendo tags… ${done} / ${mp3.length}`, 60000);
    }
    toast(`Tags escritos en ${done - fail} archivo(s)` + (fail ? ` · ${fail} con error` : '') + (skipped ? ` · ${skipped} omitidos (no MP3)` : ''), 6000);
    schedule('view detail');
  }

  /** Tras modificar un archivo cambia su tamaño/fecha: se actualiza el identificador de caché. */
  function rekey(t, newFile) {
    const oldId = t.id;
    const id = `${newFile.name}|${newFile.size}|${newFile.lastModified}`;
    t.file = newFile; t.size = newFile.size; t.lastModified = newFile.lastModified;
    if (id === oldId) return;
    lib.delete(oldId); t.id = id; lib.set(id, t);
    Store.remove([oldId]);
    if (selected.has(oldId)) { selected.delete(oldId); selected.add(id); }
    if (focusId === oldId) focusId = id;
    if (playingId === oldId) playingId = id;
    mix = mix.map((m) => (m === oldId ? id : m)); saveMix();
  }

  // ------------------------------------------------------------------ Exportación / copia
  function exportJSON() {
    const tracks = Array.from(lib.values()).map((t) => {
      const a = t.analysis ? Object.assign({}, t.analysis, {
        waveform: t.analysis.waveform ? Object.fromEntries(Object.entries(t.analysis.waveform).map(([k, v]) => [k, Array.from(v, (x) => Math.round(x * 1000) / 1000)])) : null
      }) : null;
      return { id: t.id, name: t.name, path: t.path, size: t.size, lastModified: t.lastModified, tags: t.tags, analysis: a, userCues: t.userCues || null, addedAt: t.addedAt, tagsWritten: t.tagsWritten || null };
    });
    download('harmonikey-biblioteca.json', JSON.stringify({ app: 'HarmoniKey', version: 1, exported: new Date().toISOString(), mix, tracks }), 'application/json');
  }

  async function importJSON(file) {
    const data = safeJSON(await file.text());
    if (!data || !Array.isArray(data.tracks)) { toast('Archivo de copia no válido.'); return; }
    let n = 0;
    for (const r of data.tracks) {
      if (r.analysis && r.analysis.waveform) for (const k of Object.keys(r.analysis.waveform)) r.analysis.waveform[k] = Float32Array.from(r.analysis.waveform[k]);
      const t = lib.get(r.id) || Object.assign({ file: null, handle: null, cues: [] }, r);
      if (!lib.has(r.id)) { lib.set(r.id, t); n++; }
      if (r.analysis && !t.analysis) t.analysis = r.analysis;
      t.userCues = r.userCues || t.userCues || null;
      t.status = t.analysis ? 'ok' : (t.file ? 'pending' : 'missing');
      refreshCues(t); markDirty(t);
    }
    if (Array.isArray(data.mix)) { mix = Array.from(new Set(mix.concat(data.mix))); saveMix(); }
    toast(`Copia restaurada: ${n} pista(s) nuevas.`);
    schedule('view side detail'); renderMix();
  }

  function doExport(kind) {
    $('exportMenu').hidden = true;
    const sel = Array.from(selected).map((id) => lib.get(id)).filter(Boolean);
    if (kind === 'csv') download('harmonikey.csv', EXP.csv(view), 'text/csv');
    else if (kind === 'm3u-sel') {
      const list = sel.length ? view.filter((t) => selected.has(t.id)) : view;
      download('harmonikey.m3u8', EXP.m3u(list), 'audio/x-mpegurl');
    } else if (kind === 'rekordbox') {
      const tracks = Array.from(lib.values()).filter((t) => t.analysis);
      const pl = mixTracks().filter((t) => t.analysis);
      download('harmonikey-rekordbox.xml', EXP.rekordbox(tracks, 'HarmoniKey Mix', pl.length ? pl : null), 'application/xml');
      toast('XML exportado. En rekordbox: Preferencias → Avanzado → Base de datos → rekordbox xml. Si las rutas no coinciden, usa “Reubicar”.', 8000);
    } else if (kind === 'json') exportJSON();
    else if (kind === 'import-json') $('jsonInput').click();
  }

  // ------------------------------------------------------------------ Eventos
  function bind() {
    $('btnAddFiles').onclick = pickFiles;
    $('btnAddFolder').onclick = pickFolder;
    document.querySelectorAll('[data-act]').forEach((b) => { b.onclick = () => (b.dataset.act === 'folder' ? pickFolder() : pickFiles()); });
    $('fileInput').onchange = (e) => { addEntries(Array.from(e.target.files).map((f) => ({ file: f }))); e.target.value = ''; };
    $('folderInput').onchange = (e) => { addEntries(Array.from(e.target.files).map((f) => ({ file: f, path: f.webkitRelativePath }))); e.target.value = ''; };
    $('jsonInput').onchange = (e) => { if (e.target.files[0]) importJSON(e.target.files[0]); e.target.value = ''; };

    // Arrastrar y soltar
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) { dragDepth++; $('dropOverlay').hidden = false; } });
    window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('dropOverlay').hidden = true; } });
    window.addEventListener('dragover', (e) => { if (Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault(); });
    window.addEventListener('drop', (e) => {
      if (!Array.from(e.dataTransfer.types).includes('Files')) return;
      e.preventDefault(); dragDepth = 0; $('dropOverlay').hidden = true;
      handleDrop(e.dataTransfer);
    });

    // Pestañas
    document.querySelectorAll('.tab').forEach((b) => b.onclick = () => {
      document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b));
      document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + b.dataset.tab));
      if (b.dataset.tab === 'mix') renderMix(); else schedule('rows detail');
    });

    // Cola
    $('btnPause').onclick = () => { queue.paused = !queue.paused; updateQueueBar(); if (!queue.paused) pump(); };
    $('btnCancel').onclick = () => {
      queue.cancelled = true;
      for (const t of queue.items) t.status = t.analysis ? 'ok' : 'pending';
      queue.total -= queue.items.length; queue.items = []; queue.paused = false;
      updateQueueBar(); schedule('view');
    };

    // Filtros
    let searchT = null;
    $('search').oninput = () => { clearTimeout(searchT); searchT = setTimeout(() => schedule('view'), 120); };
    ['eMin', 'eMax', 'bMin', 'bMax', 'onlyCompat'].forEach((id) => { $(id).onchange = () => schedule('view'); $(id).oninput = () => schedule('view'); });
    $('keyFilterChip').onclick = $('btnClearKey').onclick = () => { keyFilter = null; updateKeyChip(); schedule('view side'); };
    $('wheel').onclick = (e) => {
      const p = e.target.closest('[data-key]');
      if (!p) return;
      const m = p.dataset.key.match(/^(\d+)([AB])$/);
      const k = C.fromCamelot(+m[1], m[2]);
      keyFilter = keyFilter && keyFilter.pc === k.pc && keyFilter.mode === k.mode ? null : k;
      updateKeyChip();
      schedule('view side');
    };

    // Tabla
    $('thead').onclick = (e) => {
      const d = e.target.closest('[data-sort]');
      if (!d || d.dataset.sort === 'play') return;
      if (sort.col === d.dataset.sort) sort.dir = -sort.dir; else sort = { col: d.dataset.sort, dir: 1 };
      schedule('view');
    };
    $('tbody').addEventListener('scroll', () => schedule('rows'), { passive: true });
    window.addEventListener('resize', () => schedule('rows detail'));
    $('rows').addEventListener('click', (e) => {
      const pb = e.target.closest('[data-play]');
      if (pb) { const t = view[+pb.dataset.play]; selectIndex(+pb.dataset.play); togglePlay(t); return; }
      const r = e.target.closest('.row');
      if (r) { selectIndex(+r.dataset.i, e); $('tbody').focus({ preventScroll: true }); }
    });
    $('rows').addEventListener('dblclick', (e) => {
      const r = e.target.closest('.row');
      if (r) togglePlay(view[+r.dataset.i]);
    });

    // Acciones
    $('btnAnalyze').onclick = () => {
      const pend = Array.from(lib.values()).filter((t) => !t.analysis && t.status !== 'queued' && t.status !== 'running');
      if (!pend.length) toast('No hay pistas pendientes.'); else enqueue(pend);
    };
    $('btnReanalyze').onclick = () => {
      const ts = Array.from(selected).map((id) => lib.get(id)).filter(Boolean);
      if (!ts.length) { toast('Selecciona pistas primero.'); return; }
      ts.forEach((t) => { if (t.status !== 'running') t.status = 'pending'; });
      enqueue(ts);
    };
    $('btnWriteTags').onclick = writeTags;
    $('btnAddToMix').onclick = () => {
      if (!selected.size) { toast('Selecciona pistas primero (Ctrl/Shift para varias).'); return; }
      addToMix(view.filter((t) => selected.has(t.id)).map((t) => t.id));
    };
    $('btnRemove').onclick = removeSelected;

    // Exportar
    $('btnExport').onclick = (e) => { e.stopPropagation(); $('exportMenu').hidden = !$('exportMenu').hidden; };
    document.addEventListener('click', () => { $('exportMenu').hidden = true; });
    $('exportMenu').onclick = (e) => { const b = e.target.closest('[data-export]'); if (b) doExport(b.dataset.export); };

    // Detalle
    $('btnPlay').onclick = () => togglePlay();
    $('pitch').oninput = applyPitch;
    $('pitch').ondblclick = () => { $('pitch').value = 0; applyPitch(); };
    $('wave').onclick = (e) => {
      const t = focusId && lib.get(focusId);
      if (!t || !t.analysis) return;
      const r = $('wave').getBoundingClientRect();
      const time = ((e.clientX - r.left) / r.width) * t.analysis.duration;
      const go = () => { audio.currentTime = time; drawWave(); };
      if (playingId !== t.id) loadAudio(t, true).then((ok) => { if (ok) { if (audio.readyState >= 1) go(); else audio.addEventListener('loadedmetadata', go, { once: true }); } });
      else go();
    };
    $('cueButtons').onclick = (e) => {
      const t = focusId && lib.get(focusId);
      const del = e.target.closest('[data-delcue]');
      if (del && t) {
        t.userCues = t.cues.slice(); t.userCues.splice(+del.dataset.delcue, 1);
        refreshCues(t); markDirty(t); schedule('rows detail'); return;
      }
      const c = e.target.closest('[data-cue]');
      if (c) jumpCue(+c.dataset.cue);
    };
    $('btnAddCue').onclick = () => {
      const t = focusId && lib.get(focusId);
      if (!t || !t.analysis) return;
      let time = playingId === t.id ? audio.currentTime : 0;
      const beat = 60 / t.analysis.bpm;
      time = Math.max(0, t.analysis.firstBeat + Math.round((time - t.analysis.firstBeat) / beat) * beat);
      t.userCues = t.cues.slice();
      t.userCues.push({ time, label: 'Cue', user: true });
      t.userCues.sort((a, b) => a.time - b.time);
      refreshCues(t); markDirty(t); schedule('rows detail');
    };
    $('suggestions').onclick = (e) => {
      const add = e.target.closest('[data-addmix]');
      if (add) { addToMix([add.dataset.addmix]); return; }
      const s = e.target.closest('.sug');
      if (s) focusTrack(s.dataset.id);
    };
    audio.addEventListener('play', () => schedule('rows detail'));
    audio.addEventListener('pause', () => schedule('rows detail'));
    audio.addEventListener('ended', () => schedule('rows detail'));
    let lastDraw = 0;
    const tick = (ts) => {
      if (!audio.paused && ts - lastDraw > 50 && $('view-library').classList.contains('active')) { lastDraw = ts; drawWave(); }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    // Mix Builder
    $('btnMixOrder').onclick = () => orderMix($('mixMode').value);
    $('btnMixClear').onclick = () => { if (mix.length && confirm('¿Vaciar el mix?')) { mix = []; saveMix(); renderMix(); } };
    $('btnMixM3U').onclick = () => download('harmonikey-mix.m3u8', EXP.m3u(mixTracks()), 'audio/x-mpegurl');
    $('btnMixCSV').onclick = () => download('harmonikey-mix.csv', EXP.csv(mixTracks()), 'text/csv');
    $('mixList').onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const d = b.dataset;
      if (d.mdel != null) mix.splice(+d.mdel, 1);
      else if (d.mup != null && +d.mup > 0) { const i = +d.mup; [mix[i - 1], mix[i]] = [mix[i], mix[i - 1]]; }
      else if (d.mdown != null && +d.mdown < mix.length - 1) { const i = +d.mdown; [mix[i + 1], mix[i]] = [mix[i], mix[i + 1]]; }
      else if (d.mplay != null) { const t = lib.get(mix[+d.mplay]); focusId = t.id; togglePlay(t); return; }
      saveMix(); renderMix();
    };
    let dragIdx = -1;
    $('mixList').addEventListener('dragstart', (e) => { const li = e.target.closest('.mix-item'); if (!li) return; dragIdx = +li.dataset.idx; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'mix'); });
    $('mixList').addEventListener('dragover', (e) => { if (dragIdx >= 0) e.preventDefault(); });
    $('mixList').addEventListener('drop', (e) => {
      const li = e.target.closest('.mix-item');
      if (dragIdx < 0 || !li) return;
      e.preventDefault(); e.stopPropagation();
      const to = +li.dataset.idx;
      const [x] = mix.splice(dragIdx, 1); mix.splice(to, 0, x);
      dragIdx = -1; saveMix(); renderMix();
    });
    $('mixList').addEventListener('dragend', () => { dragIdx = -1; renderMix(); });

    // Ajustes
    $('btnSettings').onclick = () => {
      $('setNotation').value = settings.notation;
      $('setTagKey').checked = settings.tagKey; $('setTagKeyFmt').value = settings.tagKeyFmt;
      $('setTagBpm').checked = settings.tagBpm; $('setTagComment').checked = settings.tagComment;
      $('setCommentTpl').value = settings.commentTpl; $('setTagTitle').checked = settings.tagTitle;
      $('setWorkers').value = settings.workers; $('setMaxCues').value = settings.maxCues;
      $('settings').showModal();
    };
    $('settings').addEventListener('close', () => {
      settings.notation = $('setNotation').value;
      settings.tagKey = $('setTagKey').checked; settings.tagKeyFmt = $('setTagKeyFmt').value;
      settings.tagBpm = $('setTagBpm').checked; settings.tagComment = $('setTagComment').checked;
      settings.commentTpl = $('setCommentTpl').value || DEFAULTS.commentTpl; settings.tagTitle = $('setTagTitle').checked;
      settings.workers = Math.max(1, Math.min(8, +$('setWorkers').value || DEFAULTS.workers));
      settings.maxCues = Math.max(2, Math.min(8, +$('setMaxCues').value || 8));
      saveSettings();
      pump();
      schedule('view side detail');
      if ($('view-mix').classList.contains('active')) renderMix();
    });
    $('btnClearLib').onclick = async () => {
      if (!confirm('Se borrará la biblioteca y todos los análisis guardados (tus archivos no se tocan). ¿Continuar?')) return;
      queue.items = []; lib.clear(); selected.clear(); focusId = null; mix = []; saveMix();
      await Store.clear();
      $('settings').close();
      schedule('view side detail');
    };

    // Teclado
    document.addEventListener('keydown', (e) => {
      if (e.target.matches('input, select, textarea') || $('settings').open) return;
      if (!$('view-library').classList.contains('active')) return;
      const i = view.findIndex((t) => t.id === focusId);
      if (e.key === ' ') { e.preventDefault(); togglePlay(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const j = Math.max(0, Math.min(view.length - 1, (i < 0 ? -1 : i) + (e.key === 'ArrowDown' ? 1 : -1)));
        selectIndex(j, e.shiftKey ? { shiftKey: true } : null); scrollToIndex(j);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault(); view.forEach((t) => selected.add(t.id)); schedule('view');
      } else if (e.key === 'Delete') removeSelected();
      else if (/^[1-8]$/.test(e.key)) jumpCue(+e.key - 1);
      else if (e.key === 'Enter' && i >= 0) togglePlay(view[i]);
    });
  }

  async function removeSelected() {
    if (!selected.size) return;
    if (!confirm(`¿Quitar ${selected.size} pista(s) de la biblioteca? (los archivos no se borran)`)) return;
    const ids = Array.from(selected);
    for (const id of ids) lib.delete(id);
    queue.items = queue.items.filter((t) => lib.has(t.id));
    await Store.remove(ids);
    selected.clear();
    if (!lib.has(focusId)) focusId = null;
    mix = mix.filter((id) => lib.has(id)); saveMix();
    schedule('view side detail');
  }

  // ------------------------------------------------------------------ Inicio
  async function init() {
    bind();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSave(); });
    window.addEventListener('pagehide', flushSave);
    saveMix();
    try {
      const recs = await Store.getAll();
      for (const r of recs) {
        const t = Object.assign({ file: null, cues: [] }, r);
        t.status = t.analysis ? 'ok' : (t.status === 'error' ? 'error' : 'missing');
        refreshCues(t);
        lib.set(t.id, t);
      }
      if (recs.length) toast(`Biblioteca cargada: ${recs.length} pista(s).`);
    } catch (e) { console.warn(e); }
    schedule('view side detail');
  }

  window.HarmoniKey = { lib, enqueue, addEntries, queue, settings, orderMix, get view() { return view; }, get mix() { return mix; } };
  init();
})();
