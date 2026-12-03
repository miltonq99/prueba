/* HarmoniKey — lectura y escritura de etiquetas ID3v2 (MP3). */
(function (root) {
  'use strict';

  const syncsafe = (b, o) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
  const be32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

  function unsync(bytes) {
    const out = [];
    for (let i = 0; i < bytes.length; i++) {
      out.push(bytes[i]);
      if (bytes[i] === 0xff && bytes[i + 1] === 0x00) i++;
    }
    return Uint8Array.from(out);
  }

  function decodeText(bytes, enc) {
    if (!bytes.length) return '';
    let s;
    try {
      if (enc === 0) s = Array.from(bytes, (c) => String.fromCharCode(c)).join('');
      else if (enc === 3) s = new TextDecoder('utf-8').decode(bytes);
      else if (enc === 2) s = new TextDecoder('utf-16be').decode(bytes);
      else {
        // UTF-16 con BOM (puede haber varias cadenas, cada una con su BOM)
        let le = true, start = 0;
        if (bytes[0] === 0xfe && bytes[1] === 0xff) { le = false; start = 2; } else if (bytes[0] === 0xff && bytes[1] === 0xfe) start = 2;
        s = new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(bytes.subarray(start, start + ((bytes.length - start) & ~1)));
        s = s.replace(/﻿/g, '');
      }
    } catch (e) { s = ''; }
    return s.replace(/\u0000+$/g, '').split('\u0000')[0].trim();
  }

  /** Busca el terminador de cadena según la codificación. */
  function findTerm(bytes, start, enc) {
    if (enc === 1 || enc === 2) {
      for (let i = start; i + 1 < bytes.length; i += 2) if (bytes[i] === 0 && bytes[i + 1] === 0) return i;
      return bytes.length;
    }
    for (let i = start; i < bytes.length; i++) if (bytes[i] === 0) return i;
    return bytes.length;
  }

  /** Analiza la cabecera y los frames sin decodificarlos. */
  function parseTag(u8) {
    if (u8.length < 10 || u8[0] !== 0x49 || u8[1] !== 0x44 || u8[2] !== 0x33) return null;
    const ver = u8[3], flags = u8[5];
    const size = syncsafe(u8, 6);
    const footer = ver === 4 && (flags & 0x10) ? 10 : 0;
    const total = 10 + size + footer;
    let body = u8.subarray(10, Math.min(u8.length, 10 + size));
    if ((flags & 0x80) && ver < 4) body = unsync(body);
    let pos = 0;
    if (flags & 0x40) {
      if (ver === 3) pos = 4 + be32(body, 0);
      else if (ver === 4) pos = syncsafe(body, 0);
    }
    const frames = [];
    const idLen = ver === 2 ? 3 : 4, hdrLen = ver === 2 ? 6 : 10;
    while (pos + hdrLen <= body.length) {
      if (body[pos] === 0) break; // relleno
      const id = String.fromCharCode.apply(null, body.subarray(pos, pos + idLen));
      if (!/^[A-Z0-9]+$/.test(id)) break;
      let fsize;
      if (ver === 2) fsize = (body[pos + 3] << 16) | (body[pos + 4] << 8) | body[pos + 5];
      else if (ver === 4) fsize = syncsafe(body, pos + 4);
      else fsize = be32(body, pos + 4);
      const fflags = ver === 2 ? new Uint8Array(2) : body.slice(pos + 8, pos + 10);
      const data = body.slice(pos + hdrLen, pos + hdrLen + fsize);
      frames.push({ id, flags: fflags, data });
      pos += hdrLen + fsize;
    }
    return { ver, flags, total, frames };
  }

  const ALIAS = { TT2: 'TIT2', TP1: 'TPE1', TAL: 'TALB', TKE: 'TKEY', TBP: 'TBPM', COM: 'COMM', TCO: 'TCON', TYE: 'TYER' };

  function frameData(f, ver) {
    let data = f.data;
    if (ver === 4) {
      // indicador de longitud de datos / unsync por frame
      if (f.flags[1] & 0x01) data = data.subarray(4);
      if (f.flags[1] & 0x02) data = unsync(data);
      if (f.flags[1] & 0x0c) return null; // comprimido/cifrado
    }
    return data;
  }

  /** Lee los campos principales de un ArrayBuffer (o del principio del archivo). */
  function read(buffer) {
    const u8 = new Uint8Array(buffer);
    const tag = parseTag(u8);
    const out = {};
    if (!tag) return readV1(u8, out);
    for (const f of tag.frames) {
      const id = ALIAS[f.id] || f.id;
      const data = frameData(f, tag.ver);
      if (!data || !data.length) continue;
      const enc = data[0];
      if (id === 'COMM') {
        const dEnd = findTerm(data, 4, enc);
        const desc = decodeText(data.subarray(4, dEnd), enc);
        const text = decodeText(data.subarray(dEnd + (enc === 1 || enc === 2 ? 2 : 1)), enc);
        if (!desc && out.comment == null) out.comment = text;
      } else if (id[0] === 'T' && id !== 'TXXX') {
        const v = decodeText(data.subarray(1), enc);
        if (id === 'TIT2') out.title = v;
        else if (id === 'TPE1') out.artist = v;
        else if (id === 'TALB') out.album = v;
        else if (id === 'TKEY') out.key = v;
        else if (id === 'TBPM') out.bpm = parseFloat(v) || undefined;
        else if (id === 'TCON') out.genre = v.replace(/^\((\d+)\)$/, '$1');
        else if (id === 'TYER' || id === 'TDRC') out.year = v.slice(0, 4);
      }
    }
    out.id3Version = tag.ver;
    return out;
  }

  function readV1(u8, out) {
    // ID3v1 al final del archivo (solo si se pasó el archivo completo)
    if (u8.length >= 128) {
      const o = u8.length - 128;
      if (u8[o] === 0x54 && u8[o + 1] === 0x41 && u8[o + 2] === 0x47) {
        const str = (a, b) => decodeText(u8.subarray(o + a, o + b), 0);
        out.title = str(3, 33); out.artist = str(33, 63); out.album = str(63, 93);
      }
    }
    return out;
  }

  /** Tamaño en bytes de la etiqueta al inicio (para leer solo lo necesario). */
  function tagSize(headBytes) {
    const u8 = new Uint8Array(headBytes);
    if (u8.length < 10 || u8[0] !== 0x49 || u8[1] !== 0x44 || u8[2] !== 0x33) return 0;
    return 10 + syncsafe(u8, 6) + (u8[3] === 4 && (u8[5] & 0x10) ? 10 : 0);
  }

  // ---------------------------------------------------------------- Escritura
  function utf16(str) {
    const out = new Uint8Array(2 + str.length * 2);
    out[0] = 0xff; out[1] = 0xfe;
    for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); out[2 + i * 2] = c & 0xff; out[3 + i * 2] = c >> 8; }
    return out;
  }
  const utf8 = (s) => new TextEncoder().encode(s);
  const concat = (parts) => {
    const len = parts.reduce((a, p) => a + p.length, 0);
    const out = new Uint8Array(len);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };

  function textFrame(id, text, ver) {
    const body = ver === 4 ? concat([Uint8Array.of(3), utf8(text)]) : concat([Uint8Array.of(1), utf16(text)]);
    return { id, flags: new Uint8Array(2), data: body };
  }

  function commFrame(text, ver) {
    const lang = utf8('eng');
    const body = ver === 4
      ? concat([Uint8Array.of(3), lang, Uint8Array.of(0), utf8(text)])
      : concat([Uint8Array.of(1), lang, utf16(''), Uint8Array.of(0, 0), utf16(text)]);
    return { id: 'COMM', flags: new Uint8Array(2), data: body };
  }

  function sizeBytes(n, ss) {
    if (ss) return Uint8Array.of((n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f);
    return Uint8Array.of((n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
  }

  function isMainComment(f, ver) {
    const data = frameData(f, ver);
    if (!data || data.length < 4) return true;
    const enc = data[0];
    const dEnd = findTerm(data, 4, enc);
    return decodeText(data.subarray(4, dEnd), enc) === '';
  }

  /**
   * Devuelve un nuevo Uint8Array con la etiqueta actualizada.
   * fields: { key, bpm, comment, title, initialKeyOnly }  (undefined = no tocar)
   */
  function write(buffer, fields) {
    const u8 = new Uint8Array(buffer);
    const tag = parseTag(u8);
    let ver = 3, frames = [], audioStart = 0;
    if (tag) {
      audioStart = tag.total;
      if (tag.ver === 3 || tag.ver === 4) {
        ver = tag.ver;
        frames = tag.frames;
      } else {
        // ID3v2.2: se convierte a v2.3 conservando los campos básicos
        const info = read(buffer);
        if (info.title) frames.push(textFrame('TIT2', info.title, 3));
        if (info.artist) frames.push(textFrame('TPE1', info.artist, 3));
        if (info.album) frames.push(textFrame('TALB', info.album, 3));
        if (info.genre) frames.push(textFrame('TCON', info.genre, 3));
      }
    }
    const drop = new Set();
    if (fields.key != null) drop.add('TKEY');
    if (fields.bpm != null) drop.add('TBPM');
    if (fields.title != null) drop.add('TIT2');
    frames = frames.filter((f) => {
      if (drop.has(f.id)) return false;
      if (f.id === 'COMM' && fields.comment != null && isMainComment(f, ver)) return false;
      return true;
    });
    if (fields.title != null) frames.unshift(textFrame('TIT2', fields.title, ver));
    if (fields.key != null) frames.push(textFrame('TKEY', fields.key, ver));
    if (fields.bpm != null) frames.push(textFrame('TBPM', String(fields.bpm), ver));
    if (fields.comment != null) frames.push(commFrame(fields.comment, ver));

    const parts = [];
    for (const f of frames) {
      parts.push(utf8(f.id), sizeBytes(f.data.length, ver === 4), f.flags.length === 2 ? f.flags : new Uint8Array(2), f.data);
    }
    const padding = new Uint8Array(1024);
    const body = concat(parts.concat([padding]));
    const header = concat([utf8('ID3'), Uint8Array.of(ver, 0, 0), sizeBytes(body.length, true)]);
    return concat([header, body, u8.subarray(audioStart)]);
  }

  const api = { read, write, tagSize, parseTag };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HKID3 = api;
})(typeof self !== 'undefined' ? self : this);
