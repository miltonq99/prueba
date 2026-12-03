/* Pruebas de lectura/escritura ID3: node tests/id3.test.js */
'use strict';
const assert = require('assert');
const ID3 = require('../js/id3.js');

const audio = Uint8Array.from({ length: 4000 }, (_, i) => (i * 7) & 0xff);
audio[0] = 0xff; audio[1] = 0xfb;

// 1) Archivo sin etiqueta
let out = ID3.write(audio.buffer, { key: '8A', bpm: 128, comment: '8A - Energy 7' });
let info = ID3.read(out.buffer);
assert.strictEqual(info.key, '8A');
assert.strictEqual(info.bpm, 128);
assert.strictEqual(info.comment, '8A - Energy 7');
assert.deepStrictEqual(Array.from(out.subarray(out.length - audio.length)), Array.from(audio), 'audio intacto');

// 2) Reescritura conservando otros frames y versión 2.3
out = ID3.write(out.buffer, { title: 'Canción ñ — test' });
out = ID3.write(out.buffer, { key: '9A', comment: '9A - Energy 8' });
info = ID3.read(out.buffer);
assert.strictEqual(info.title, 'Canción ñ — test');
assert.strictEqual(info.key, '9A');
assert.strictEqual(info.bpm, 128);
assert.strictEqual(info.comment, '9A - Energy 8');
assert.strictEqual(info.id3Version, 3);
assert.deepStrictEqual(Array.from(out.subarray(out.length - audio.length)), Array.from(audio));
assert.strictEqual(ID3.tagSize(out.buffer), out.length - audio.length);

// 3) Etiqueta v2.4 existente (UTF-8)
const enc = new TextEncoder();
const frame = (id, payload) => {
  const n = payload.length;
  return Uint8Array.from([...enc.encode(id), (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127, 0, 0, ...payload]);
};
const f1 = frame('TPE1', [3, ...enc.encode('Artista Ü')]);
const f2 = frame('TIT2', [3, ...enc.encode('Tema')]);
const bodyLen = f1.length + f2.length;
const v24 = Uint8Array.from([...enc.encode('ID3'), 4, 0, 0, 0, 0, (bodyLen >> 7) & 127, bodyLen & 127, ...f1, ...f2, ...audio]);
info = ID3.read(v24.buffer);
assert.strictEqual(info.artist, 'Artista Ü');
out = ID3.write(v24.buffer, { key: 'Am', bpm: 124.5 });
info = ID3.read(out.buffer);
assert.strictEqual(info.id3Version, 4);
assert.strictEqual(info.artist, 'Artista Ü');
assert.strictEqual(info.title, 'Tema');
assert.strictEqual(info.key, 'Am');
assert.strictEqual(info.bpm, 124.5);
assert.deepStrictEqual(Array.from(out.subarray(out.length - audio.length)), Array.from(audio));

console.log('✓ ID3: todas las pruebas pasaron');
