/* HarmoniKey — exportación a CSV, M3U8 y rekordbox XML. */
(function (root) {
  'use strict';
  const C = root.HKCamelot || (typeof require !== 'undefined' ? require('./camelot.js') : null);

  const csvCell = (v) => {
    const s = v == null ? '' : String(v);
    return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const xmlEsc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function keyOf(t) { return t.analysis && t.analysis.key && t.analysis.key.pc >= 0 ? t.analysis.key : null; }

  function csv(tracks) {
    const head = ['Artista', 'Título', 'Camelot', 'Tonalidad', 'Open Key', 'Confianza', 'BPM', 'Energía', 'Duración (s)', 'Cues', 'Archivo'];
    const lines = [head.join(',')];
    for (const t of tracks) {
      const a = t.analysis || {}, k = keyOf(t);
      lines.push([
        t.tags.artist, t.tags.title,
        k ? C.camelotStr(k.pc, k.mode) : '', k ? C.musicalStr(k.pc, k.mode) : '', k ? C.openKeyStr(k.pc, k.mode) : '',
        a.keyConfidence != null ? Math.round(a.keyConfidence * 100) + '%' : '',
        a.bpm || '', a.energy || '', a.duration ? a.duration.toFixed(1) : '',
        (t.cues || []).map((c) => c.label + '@' + c.time.toFixed(2)).join(' | '),
        t.path || t.name
      ].map(csvCell).join(','));
    }
    return '﻿' + lines.join('\r\n');
  }

  function m3u(tracks) {
    const out = ['#EXTM3U'];
    for (const t of tracks) {
      const dur = t.analysis ? Math.round(t.analysis.duration) : -1;
      const k = keyOf(t);
      const extra = k ? ` [${C.camelotStr(k.pc, k.mode)} · ${t.analysis.bpm} BPM · E${t.analysis.energy}]` : '';
      out.push(`#EXTINF:${dur},${t.tags.artist ? t.tags.artist + ' - ' : ''}${t.tags.title}${extra}`);
      out.push(t.path || t.name);
    }
    return out.join('\r\n') + '\r\n';
  }

  /** Colección rekordbox XML con rejilla de tempo, tonalidad y hot cues (A–H). */
  function rekordbox(tracks, playlistName, playlistTracks) {
    const COLORS = [[230, 40, 40], [255, 140, 0], [230, 215, 0], [40, 200, 80], [16, 177, 118], [48, 90, 255], [170, 70, 255], [255, 80, 160]];
    const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<DJ_PLAYLISTS Version="1.0.0">',
      '  <PRODUCT Name="HarmoniKey" Version="1.0" Company=""/>', `  <COLLECTION Entries="${tracks.length}">`];
    tracks.forEach((t, i) => {
      const a = t.analysis || {}, k = keyOf(t);
      const loc = 'file://localhost/' + (t.path || t.name).split('/').map(encodeURIComponent).join('/');
      const attrs = [
        `TrackID="${i + 1}"`, `Name="${xmlEsc(t.tags.title)}"`, `Artist="${xmlEsc(t.tags.artist)}"`,
        `Album="${xmlEsc(t.tags.album || '')}"`, `Genre="${xmlEsc(t.tags.genre || '')}"`,
        `TotalTime="${Math.round(a.duration || 0)}"`, `AverageBpm="${(a.bpm || 0).toFixed(2)}"`,
        `Tonality="${k ? C.musicalStr(k.pc, k.mode) : ''}"`,
        `Comments="${xmlEsc(k ? C.camelotStr(k.pc, k.mode) + ' - Energy ' + a.energy : '')}"`,
        `Rating="0"`, `Location="${xmlEsc(loc)}"`
      ];
      lines.push(`    <TRACK ${attrs.join(' ')}>`);
      if (a.bpm) {
        let first = a.downbeat != null ? a.downbeat : a.firstBeat || 0;
        const beat = 60 / a.bpm;
        while (first < 0) first += beat * 4;
        lines.push(`      <TEMPO Inizio="${first.toFixed(3)}" Bpm="${a.bpm.toFixed(2)}" Metro="4/4" Battito="1"/>`);
      }
      (t.cues || []).slice(0, 8).forEach((c, n) => {
        const [r, g, b] = COLORS[n % COLORS.length];
        lines.push(`      <POSITION_MARK Name="${xmlEsc(c.label)}" Type="0" Start="${c.time.toFixed(3)}" Num="${n}" Red="${r}" Green="${g}" Blue="${b}"/>`);
        lines.push(`      <POSITION_MARK Name="${xmlEsc(c.label)}" Type="0" Start="${c.time.toFixed(3)}" Num="-1"/>`);
      });
      lines.push('    </TRACK>');
    });
    lines.push('  </COLLECTION>', '  <PLAYLISTS>', '    <NODE Type="0" Name="ROOT" Count="1">');
    const pl = playlistTracks && playlistTracks.length ? playlistTracks : tracks;
    lines.push(`      <NODE Name="${xmlEsc(playlistName || 'HarmoniKey')}" Type="1" KeyType="0" Entries="${pl.length}">`);
    for (const t of pl) lines.push(`        <TRACK Key="${tracks.indexOf(t) + 1}"/>`);
    lines.push('      </NODE>', '    </NODE>', '  </PLAYLISTS>', '</DJ_PLAYLISTS>');
    return lines.join('\n');
  }

  const api = { csv, m3u, rekordbox };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HKExport = api;
})(typeof self !== 'undefined' ? self : this);
