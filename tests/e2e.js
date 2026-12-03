/*
 * Prueba end-to-end en Chromium (Playwright): node tests/e2e.js <carpeta-con-audio> [carpeta-capturas]
 * Carga archivos, espera el análisis por lotes, comprueba resultados, escribe tags y exporta.
 */
'use strict';
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');
const ID3 = require('../js/id3.js');

const audioDir = process.argv[2];
const shotDir = process.argv[3] || audioDir;
const EXPECT = { 'Am 128': ['8A', 128], 'E 140': ['12B', 140], 'Fm 174': ['4A', 174], 'Am 124': ['8A', 124], 'Tema Mp3': ['8A', 128] };

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', (d) => d.accept());
  await page.addInitScript(() => { delete window.showDirectoryPicker; delete window.showOpenFilePicker; });
  await page.goto('file://' + path.resolve(__dirname, '..', 'index.html'));

  const files = fs.readdirSync(audioDir).filter((f) => /\.(wav|mp3)$/.test(f)).map((f) => path.join(audioDir, f));
  const t0 = Date.now();
  await page.setInputFiles('#fileInput', files);
  await page.waitForFunction((n) => {
    const l = Array.from(window.HarmoniKey.lib.values());
    return l.length === n && l.every((t) => t.status === 'ok' || t.status === 'error');
  }, files.length, { timeout: 120000 });
  console.log(`Análisis de ${files.length} archivos: ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  const res = await page.evaluate(() => Array.from(window.HarmoniKey.lib.values()).map((t) => ({
    name: t.name, artist: t.tags.artist, title: t.tags.title, status: t.status, error: t.error,
    key: t.analysis && window.HKCamelot.camelotStr(t.analysis.key.pc, t.analysis.key.mode),
    bpm: t.analysis && t.analysis.bpm, energy: t.analysis && t.analysis.energy,
    cues: t.cues.map((c) => c.label + '@' + c.time.toFixed(2)).join(', ')
  })));
  let fail = 0;
  for (const r of res) {
    const exp = Object.entries(EXPECT).find(([k]) => r.name.includes(k));
    const ok = r.status === 'ok' && exp && r.key === exp[1][0] && Math.abs(r.bpm - exp[1][1]) < 0.2;
    if (!ok) fail++;
    console.log(`${ok ? '✓' : '✗'} ${r.name}: ${r.artist} / ${r.title} → ${r.key} ${r.bpm} BPM E${r.energy} [${r.cues}] ${r.error || ''}`);
  }

  // Selección + detalle + captura
  await page.click('.row >> nth=0');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(shotDir, 'biblioteca.png') });

  // Escritura de tags en el MP3 (sin acceso a carpetas → descarga)
  const mp3Idx = await page.evaluate(() => window.HarmoniKey.view.findIndex((t) => /\.mp3$/.test(t.name)));
  await page.click(`.row[data-i="${mp3Idx}"]`);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnWriteTags')]);
  const out = path.join(shotDir, 'tagged.mp3');
  await dl.saveAs(out);
  const buf = fs.readFileSync(out);
  const info = ID3.read(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
  const tagOk = info.key === '8A' && info.bpm === 128 && /^8A - Energy \d+$/.test(info.comment) && info.title === 'Tema Mp3';
  if (!tagOk) fail++;
  console.log(`${tagOk ? '✓' : '✗'} Tags escritos: ${JSON.stringify(info)}`);

  // Mix Builder: añadir todo y ordenar
  await page.keyboard.press('Control+a');
  await page.click('#btnAddToMix');
  await page.click('.tab[data-tab="mix"]');
  await page.click('#btnMixOrder');
  await page.waitForTimeout(300);
  const mixKeys = await page.evaluate(() => window.HarmoniKey.mix.map((id) => {
    const t = window.HarmoniKey.lib.get(id); return window.HKCamelot.camelotStr(t.analysis.key.pc, t.analysis.key.mode) + ' E' + t.analysis.energy;
  }));
  console.log('Mix ordenado:', mixKeys.join(' → '), '|', await page.textContent('#mixScore'));
  await page.screenshot({ path: path.join(shotDir, 'mix.png') });

  // Persistencia: recargar y comprobar que la biblioteca sigue
  await page.waitForTimeout(1200); // dejar que termine el guardado diferido
  console.log('Registros en IndexedDB antes de recargar:', await page.evaluate(async () => (await window.HKStore.getAll()).length));
  await page.reload();
  await page.waitForFunction(() => window.HarmoniKey.lib.size > 0, null, { timeout: 10000 });
  const persisted = await page.evaluate(() => Array.from(window.HarmoniKey.lib.values()).filter((t) => t.analysis).length);
  const persistOk = persisted === files.length;
  if (!persistOk) fail++;
  console.log(`${persistOk ? '✓' : '✗'} Persistencia tras recargar: ${persisted} pistas con análisis`);

  // Exportación rekordbox
  await page.click('#btnExport');
  const [xml] = await Promise.all([page.waitForEvent('download'), page.click('[data-export="rekordbox"]')]);
  const xmlPath = path.join(shotDir, 'rekordbox.xml');
  await xml.saveAs(xmlPath);
  const xmlText = fs.readFileSync(xmlPath, 'utf8');
  const xmlOk = (xmlText.match(/<TRACK TrackID/g) || []).length === files.length && xmlText.includes('POSITION_MARK') && xmlText.includes('Tonality="Am"');
  if (!xmlOk) fail++;
  console.log(`${xmlOk ? '✓' : '✗'} rekordbox XML exportado`);

  if (errors.length) { fail++; console.log('Errores de consola:\n  ' + errors.join('\n  ')); }
  await browser.close();
  console.log(fail ? `\n${fail} comprobación(es) fallida(s)` : '\nE2E OK');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
