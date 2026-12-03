/* Pruebas del motor de análisis y de la notación Camelot: node tests/analysis.test.js */
'use strict';
const assert = require('assert');
const A = require('../js/analysis.js');
const C = require('../js/camelot.js');
const S = require('./synth.js');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('✓', name); } catch (e) { failed++; console.log('✗', name, '\n  ', e.message); }
}

test('Camelot: conversiones básicas', () => {
  assert.strictEqual(C.camelotStr(9, 'minor'), '8A');
  assert.strictEqual(C.camelotStr(0, 'major'), '8B');
  assert.strictEqual(C.camelotStr(4, 'major'), '12B');
  assert.strictEqual(C.camelotStr(5, 'minor'), '4A');
  assert.strictEqual(C.openKeyStr(0, 'major'), '1d');
  for (let pc = 0; pc < 12; pc++) for (const m of ['major', 'minor']) {
    const c = C.toCamelot(pc, m);
    assert.deepStrictEqual(C.fromCamelot(c.num, c.letter), { pc, mode: m });
    assert.deepStrictEqual(C.parseKey(C.camelotStr(pc, m)), { pc, mode: m });
    assert.deepStrictEqual(C.parseKey(C.musicalStr(pc, m)), { pc, mode: m });
    assert.deepStrictEqual(C.parseKey(C.openKeyStr(pc, m)), { pc, mode: m });
  }
});

test('Camelot: relaciones armónicas', () => {
  const am = { pc: 9, mode: 'minor' };
  assert.strictEqual(C.relation(am, { pc: 4, mode: 'minor' }).code, 'up1');   // 9A
  assert.strictEqual(C.relation(am, { pc: 2, mode: 'minor' }).code, 'down1'); // 7A
  assert.strictEqual(C.relation(am, { pc: 0, mode: 'major' }).code, 'relative'); // 8B
  assert.strictEqual(C.relation(am, { pc: 11, mode: 'minor' }).code, 'boost2'); // 10A
  assert.strictEqual(C.relation(am, { pc: 10, mode: 'minor' }).code, 'semitone'); // 3A (+7)
  assert.strictEqual(C.relation(am, { pc: 3, mode: 'minor' }).code, 'clash');
  assert.ok(C.bpmScore(128, 64).score === 1);
  assert.ok(C.bpmScore(128, 140).score < 0.5);
});

function run(name, opts, expect) {
  test(name, () => {
    const sr = 22050;
    const x = S.synthTrack(Object.assign({ sr }, opts));
    const r = A.analyze(x, sr);
    const key = C.camelotStr(r.key.pc, r.key.mode);
    console.log(`   tonalidad ${key} (${C.musicalStr(r.key.pc, r.key.mode)}, conf ${(r.keyConfidence * 100).toFixed(0)}%)  bpm ${r.bpm}  energía ${r.energy}  ` +
      `cues ${r.cues.map((c) => c.label + '@' + c.time.toFixed(1)).join(', ')}  ${r.analysisMs} ms`);
    assert.strictEqual(key, expect.key, 'tonalidad');
    assert.ok(Math.abs(r.bpm - expect.bpm) < 0.2, 'bpm ' + r.bpm);
    assert.ok(r.energy >= 1 && r.energy <= 10);
    if (expect.cueBars) {
      for (const bar of expect.cueBars) {
        const t = bar * 4 * 60 / expect.bpm;
        assert.ok(r.cues.some((c) => Math.abs(c.time - t) < 0.08), 'cue cerca del compás ' + bar);
      }
    }
  });
}

run('Análisis: La menor, 128 BPM, estructura EDM', { bpm: 128, progression: S.A_MINOR, structure: S.EDM_STRUCTURE },
  { key: '8A', bpm: 128, cueBars: [8, 24, 32] });
run('Análisis: Mi mayor, 140 BPM', { bpm: 140, progression: S.E_MAJOR, structure: S.EDM_STRUCTURE, seed: 7 },
  { key: '12B', bpm: 140 });
run('Análisis: Fa menor, 174 BPM', { bpm: 174, progression: S.F_MINOR, structure: S.EDM_STRUCTURE, seed: 3 },
  { key: '4A', bpm: 174 });
run('Análisis: La menor, 122.5 BPM', { bpm: 122.5, progression: S.A_MINOR, structure: S.EDM_STRUCTURE, seed: 9 },
  { key: '8A', bpm: 122.5 });

if (failed) { console.log(`\n${failed} prueba(s) fallida(s)`); process.exit(1); }
console.log('\nTodas las pruebas pasaron');
