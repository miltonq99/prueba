/* Prueba de carga: node tests/stress.js <carpeta-con-muchos-audios> — mide el lote y el rendimiento de la tabla. */
'use strict';
const path = require('path'), fs = require('fs');
const { chromium } = require('playwright');
(async () => {
  const dir = process.argv[2];
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => { delete window.showDirectoryPicker; delete window.showOpenFilePicker; });
  await page.goto('file://' + path.resolve(__dirname, '..', 'index.html'));
  const files = fs.readdirSync(dir).map((f) => path.join(dir, f));
  const t0 = Date.now();
  await page.setInputFiles('#fileInput', files);
  let last = '';
  while (true) {
    const st = await page.evaluate(() => {
      const l = Array.from(window.HarmoniKey.lib.values());
      return { n: l.length, ok: l.filter((t) => t.status === 'ok').length, err: l.filter((t) => t.status === 'error').length,
        mem: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : 0, q: document.getElementById('qText').textContent + ' ' + document.getElementById('qEta').textContent };
    });
    if (st.q !== last) { console.log(`${((Date.now() - t0) / 1000).toFixed(0)}s  ${st.q}  heap ${st.mem} MB`); last = st.q; }
    if (st.n === files.length && st.ok + st.err === st.n) { console.log(`Lote: ${st.ok} OK, ${st.err} errores en ${((Date.now() - t0) / 1000).toFixed(1)} s`); break; }
    await page.waitForTimeout(3000);
  }
  // Tabla con 20 000 pistas
  const ms = await page.evaluate(() => {
    const H = window.HarmoniKey, src = Array.from(H.lib.values())[0];
    for (let i = 0; i < 20000; i++) {
      const t = Object.assign({}, src, { id: 'fake' + i, name: 'fake' + i + '.mp3', tags: { artist: 'Artista ' + (i % 500), title: 'Tema ' + i }, addedAt: Date.now() + i,
        analysis: Object.assign({}, src.analysis, { bpm: 90 + (i % 90), energy: 1 + (i % 10), key: { pc: i % 12, mode: i % 2 ? 'minor' : 'major' } }) });
      H.lib.set(t.id, t);
    }
    const t0 = performance.now();
    document.getElementById('search').value = '8a';
    document.getElementById('search').dispatchEvent(new Event('input'));
    return performance.now() - t0;
  });
  await page.waitForTimeout(500);
  const t1 = Date.now();
  for (let i = 0; i < 20; i++) { await page.mouse.move(500, 400); await page.mouse.wheel(0, 3000); }
  console.log('Filtro “8a” sobre', await page.textContent('#tfoot'), `· 20 scrolls en ${Date.now() - t1} ms`);
  await page.fill('#search', '');
  await page.click('[data-sort="bpm"]');
  await page.waitForTimeout(300);
  console.log('Orden por BPM:', await page.textContent('#tfoot'));
  if (errors.length) console.log('Errores:', errors);
  await browser.close();
})();
